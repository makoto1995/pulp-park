use super::*;
use fs2::FileExt;
use std::fs::OpenOptions;

use tempfile::NamedTempFile;

/// 每个下载持有一个系统文件锁，后台入口和前台使用同一额度，进程终止自动释放。
pub struct DownloadSlot {
    _lease: NamedTempFile,
}
#[derive(Default)]
pub struct ActiveDownloads(BTreeSet<String>);
impl ActiveDownloads {
    /// 进程退出会释放文件锁。共享锁只用来区分遗留文件与正在执行的任务。
    pub fn read(root: &Path) -> Result<Self> {
        let dir = root.join("download_workers");
        let gate = match OpenOptions::new().read(true).open(dir.join("queue.lock")) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err(Error::Unavailable),
        };
        FileExt::lock_shared(&gate).map_err(|_| Error::Unavailable)?;
        let mut owners = BTreeSet::new();
        for entry in fs::read_dir(dir).map_err(|_| Error::Unavailable)? {
            let entry = entry.map_err(|_| Error::Unavailable)?;
            let name = entry.file_name();
            let Some((owner, _)) = name
                .to_str()
                .and_then(|s| s.strip_prefix("active-"))
                .and_then(|s| s.rsplit_once('-'))
            else {
                continue;
            };
            if !entry.file_type().map_err(|_| Error::Unavailable)?.is_file() {
                return Err(Error::Invalid);
            }
            let file = match OpenOptions::new().read(true).open(entry.path()) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err(Error::Unavailable),
            };
            if !crate::recovery::try_lock_file(&file, false).map_err(|_| Error::Unavailable)? {
                owners.insert(owner.to_owned());
            }
        }
        Ok(Self(owners))
    }

    pub fn contains(&self, source: &str, work: &str) -> bool {
        !self.0.is_empty() && self.0.contains(&format!("{}-{}", hash(source), hash(work)))
    }
}

impl DownloadSlot {
    pub fn acquire(
        root: &Path,
        source: &str,
        work: &str,
        site_limit: usize,
        work_limit: usize,
    ) -> Result<Option<Self>> {
        let dir = root.join("download_workers");
        fs::create_dir_all(&dir).map_err(|_| Error::Unavailable)?;
        if fs::symlink_metadata(&dir)
            .map_err(|_| Error::Unavailable)?
            .file_type()
            .is_symlink()
        {
            return Err(Error::Invalid);
        }
        let gate = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("queue.lock"))
            .map_err(|_| Error::Unavailable)?;
        FileExt::lock_exclusive(&gate).map_err(|_| Error::Unavailable)?;
        let site = hash(source);
        let owner = format!("{site}-{}", hash(work));
        let mut sites = BTreeSet::new();
        let mut works = 0;
        for entry in fs::read_dir(&dir).map_err(|_| Error::Unavailable)? {
            let entry = entry.map_err(|_| Error::Unavailable)?;
            if !entry.file_name().to_string_lossy().starts_with("active-") {
                continue;
            }
            if !entry.file_type().map_err(|_| Error::Unavailable)?.is_file() {
                return Err(Error::Invalid);
            }
            let path = entry.path();
            let file = match OpenOptions::new().read(true).write(true).open(&path) {
                Ok(f) => f,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err(Error::Unavailable),
            };
            if crate::recovery::try_lock_file(&file, true).map_err(|_| Error::Unavailable)? {
                drop(file);
                let _ = fs::remove_file(path);
                continue;
            }
            let name = entry.file_name();
            let name = name.to_str().ok_or(Error::Invalid)?;
            let record = name
                .strip_prefix("active-")
                .and_then(|v| v.rsplit_once('-'))
                .map(|(record, _)| record)
                .ok_or(Error::Invalid)?;
            if record == owner {
                return Ok(None);
            }
            let (s, _) = record.split_once('-').ok_or(Error::Invalid)?;
            sites.insert(s.to_owned());
            if s == site {
                works += 1;
            }
        }
        if works >= work_limit.clamp(1, 8) || works == 0 && sites.len() >= site_limit.clamp(1, 8) {
            return Ok(None);
        }
        let lease = tempfile::Builder::new()
            .prefix(&format!("active-{owner}-"))
            .tempfile_in(&dir)
            .map_err(|_| Error::Unavailable)?;
        FileExt::lock_exclusive(lease.as_file()).map_err(|_| Error::Unavailable)?;
        Ok(Some(Self { _lease: lease }))
    }
}

pub struct DownloadPlan {
    pub directory: PathBuf,
    pub media: String,
    pub chapters: Vec<(String, String)>,
    pub item: Value,
    pub selection: Value,
    pub quality: u32,
    pub bundle_nodes: Value,
}
fn queued(data: &Value) -> bool {
    matches!(data["status"].as_i64(), Some(0 | 1))
        && data.get("deletingChapters").is_none_or(Value::is_null)
}
/// 只监视正在传输的视频。暂停、移除或更换逻辑线路时放弃旧请求。
pub fn video_pending(db: &Connection, source: &str, work: &str, selection: &Value) -> Result<bool> {
    let (_, row) = task(db, &format!("{source}:{work}"), source, work)?;
    Ok(queued(&row) && row["media"] == "video" && row["videoSelection"] == *selection)
}

fn string_set_field(t: &Value, key: &str) -> std::collections::HashSet<String> {
    t.get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

fn failed_map_field(t: &Value) -> serde_json::Map<String, Value> {
    t.get("failedChapters")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

pub(super) fn materialize_legacy_chapter_states(t: &mut Value) {
    let completed = string_set_field(t, "completed");
    let mut paused = string_set_field(t, "pausedChapters");
    let mut failed = failed_map_field(t);
    let legacy_status = t["status"].as_i64().unwrap_or(0);
    let legacy_error = t["error"].as_str().unwrap_or("UNAVAILABLE").to_owned();
    if let Some(chapters) = t["chapters"].as_array() {
        if legacy_status == 2 && paused.is_empty() {
            for c in chapters {
                if let Some(id) = c["id"].as_str() {
                    if !completed.contains(id) && !failed.contains_key(id) {
                        paused.insert(id.to_owned());
                    }
                }
            }
            let mut list: Vec<String> = paused.into_iter().collect();
            list.sort();
            t["pausedChapters"] = serde_json::json!(list);
        } else if legacy_status == 4 && failed.is_empty() {
            for c in chapters {
                if let Some(id) = c["id"].as_str() {
                    if !completed.contains(id) && !paused.contains(id) {
                        failed.insert(id.to_owned(), Value::from(legacy_error.clone()));
                    }
                }
            }
            t["failedChapters"] = Value::Object(failed);
        }
    }
}

pub(super) fn recompute_work_status(t: &mut Value) -> bool {
    let completed = string_set_field(t, "completed");
    let mut paused = string_set_field(t, "pausedChapters");
    let mut failed = failed_map_field(t);

    let chapter_ids: Vec<String> = t["chapters"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| c["id"].as_str().map(str::to_owned))
        .collect();
    let valid: std::collections::HashSet<&str> = chapter_ids.iter().map(String::as_str).collect();
    paused.retain(|id| valid.contains(id.as_str()) && !completed.contains(id));
    failed.retain(|id, _| valid.contains(id.as_str()) && !completed.contains(id));

    let mut paused_list: Vec<String> = paused.iter().cloned().collect();
    paused_list.sort();
    t["pausedChapters"] = serde_json::json!(paused_list);
    t["failedChapters"] = Value::Object(failed.clone());

    let done_count = chapter_ids
        .iter()
        .filter(|id| completed.contains(id.as_str()))
        .count();
    let total_count = chapter_ids.len();
    t["done"] = Value::from(done_count);
    t["total"] = Value::from(total_count);

    let all_done = total_count > 0 && done_count == total_count;
    if all_done {
        t["status"] = Value::from(3);
        t["error"] = Value::Null;
        t["activeChapter"] = Value::Null;
        return true;
    }

    let has_runnable = chapter_ids
        .iter()
        .any(|id| !completed.contains(id) && !paused.contains(id) && !failed.contains_key(id));
    if has_runnable {
        if t["status"].as_i64() != Some(1) {
            t["status"] = Value::from(0);
        }
        t["error"] = Value::Null;
    } else if !failed.is_empty() {
        t["status"] = Value::from(4);
        t["error"] = failed
            .values()
            .find_map(Value::as_str)
            .map(Value::from)
            .unwrap_or(Value::Null);
        t["activeChapter"] = Value::Null;
    } else {
        t["status"] = Value::from(2);
        t["error"] = Value::Null;
        t["activeChapter"] = Value::Null;
    }
    false
}

pub fn plan(db: &Connection, source: &str, work: &str) -> Result<DownloadPlan> {
    let uid = format!("{source}:{work}");
    let (dir, task) = task(db, &uid, source, work)?;
    if !queued(&task) {
        return Err(Error::Unavailable);
    }
    let directory = owned_directory(db, source, work, &dir)?;
    let completed = string_set_field(&task, "completed");
    let paused = string_set_field(&task, "pausedChapters");
    let failed = failed_map_field(&task);
    let chapters = task["chapters"]
        .as_array()
        .ok_or(Error::Invalid)?
        .iter()
        .filter(|chapter| {
            chapter["id"].as_str().is_some_and(|id| {
                !completed.contains(id) && !paused.contains(id) && !failed.contains_key(id)
            })
        })
        .map(|c| {
            Ok((
                c["id"].as_str().ok_or(Error::Invalid)?.to_owned(),
                c["title"].as_str().ok_or(Error::Invalid)?.to_owned(),
            ))
        })
        .collect::<Result<_>>()?;
    Ok(DownloadPlan {
        directory,
        media: task["media"].as_str().ok_or(Error::Invalid)?.into(),
        chapters,
        item: task["item"].clone(),
        selection: task["videoSelection"].clone(),
        quality: task["videoQuality"]
            .as_u64()
            .and_then(|v| v.try_into().ok())
            .unwrap_or(0),
        bundle_nodes: task["bundleNodes"].clone(),
    })
}

pub fn set_active_chapter(
    db: &mut Connection,
    source: &str,
    work: &str,
    chapter: Option<&str>,
) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let uid = format!("{source}:{work}");
    let (_, mut t) = match task(&tx, &uid, source, work) {
        Ok(v) => v,
        Err(Error::Unavailable) => return Ok(()),
        Err(e) => return Err(e),
    };
    t["activeChapter"] = chapter.map(Value::from).unwrap_or(Value::Null);
    tx.execute(
        "UPDATE download_tasks SET json=? WHERE uid=?",
        params![t.to_string(), uid],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn with_chapter<T>(
    db: &mut Connection,
    source: &str,
    work: &str,
    chapter: &str,
    expected: &Path,
    selection: Option<&Value>,
    operation: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let plan = plan(&tx, source, work)?;
    if plan.directory != expected
        || selection.is_some_and(|s| *s != plan.selection)
        || !plan.chapters.iter().any(|(id, _)| id == chapter)
    {
        return Err(Error::Unavailable);
    }
    let dir = if plan.media == "video" {
        let single = plan.item["singleChapterId"]
            .as_str()
            .filter(|v| !v.is_empty())
            .unwrap_or("_");
        if !plan.item["chapters"]
            .as_array()
            .is_some_and(|v| !v.is_empty())
            && chapter == single
        {
            plan.directory
        } else {
            plan.directory.join(format!("episode_{}", hash(chapter)))
        }
    } else {
        plan.directory.join(hash(chapter))
    };
    if !dir.try_exists().map_err(|_| Error::Unavailable)? {
        fs::create_dir_all(&dir).map_err(|_| Error::Unavailable)?;
    }
    if !dir.is_dir() || dir.canonicalize().map_err(|_| Error::Unavailable)? != dir {
        return Err(Error::Invalid);
    }
    let result = operation(&dir)?;
    tx.commit()?;
    Ok(result)
}

pub fn change_status(db: &mut Connection, source: &str, work: &str, resume: bool) -> Result<()> {
    let _ = change_chapter_status(db, source, work, None, resume)?;
    Ok(())
}

/// 精确变更单章或整部作品的暂停/恢复状态。
/// 返回 `true` 表示当前正在执行的下载线程受到影响需要取消。
pub fn change_chapter_status(
    db: &mut Connection,
    source: &str,
    work: &str,
    chapter: Option<&str>,
    resume: bool,
) -> Result<bool> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let uid = format!("{source}:{work}");
    let (_, mut t) = task(&tx, &uid, source, work)?;
    if !matches!(t["status"].as_i64(), Some(0 | 1 | 2 | 4)) || !t["deletingChapters"].is_null() {
        return Err(Error::Invalid);
    }
    let need_cancel = if let Some(ch_id) = chapter {
        let chapters = t["chapters"].as_array().ok_or(Error::Invalid)?;
        if !chapters.iter().any(|c| c["id"].as_str() == Some(ch_id)) {
            return Err(Error::Invalid);
        }
        let completed = string_set_field(&t, "completed");
        if completed.contains(ch_id) {
            return Ok(false);
        }
        materialize_legacy_chapter_states(&mut t);
        let mut paused = string_set_field(&t, "pausedChapters");
        let mut failed = failed_map_field(&t);
        if resume {
            paused.remove(ch_id);
            failed.remove(ch_id);
            let mut list: Vec<String> = paused.into_iter().collect();
            list.sort();
            t["pausedChapters"] = serde_json::json!(list);
            t["failedChapters"] = Value::Object(failed);
            recompute_work_status(&mut t);
            false
        } else {
            let was_active = t["activeChapter"].as_str() == Some(ch_id);
            paused.insert(ch_id.to_owned());
            failed.remove(ch_id);
            if was_active {
                t["activeChapter"] = Value::Null;
            }
            let mut list: Vec<String> = paused.into_iter().collect();
            list.sort();
            t["pausedChapters"] = serde_json::json!(list);
            t["failedChapters"] = Value::Object(failed);
            recompute_work_status(&mut t);
            was_active || t["status"].as_i64() == Some(2)
        }
    } else {
        write_queue_status(&tx, &uid, &mut t, resume)?;
        tx.commit()?;
        return Ok(!resume);
    };
    tx.execute(
        "UPDATE download_tasks SET json=? WHERE uid=?",
        params![t.to_string(), uid],
    )?;
    tx.commit()?;
    Ok(need_cancel)
}

fn write_queue_status(
    tx: &rusqlite::Transaction<'_>,
    uid: &str,
    t: &mut Value,
    resume: bool,
) -> Result<()> {
    if resume {
        t["pausedChapters"] = serde_json::json!([]);
        t["failedChapters"] = serde_json::json!({});
        t["status"] = Value::from(0);
        t["error"] = Value::Null;
    } else {
        let completed = string_set_field(t, "completed");
        let failed = failed_map_field(t);
        let mut paused: Vec<String> = t["chapters"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|c| c["id"].as_str())
            .filter(|id| !completed.contains(*id) && !failed.contains_key(*id))
            .map(str::to_owned)
            .collect();
        paused.sort();
        t["pausedChapters"] = serde_json::json!(paused);
        t["activeChapter"] = Value::Null;
        t["status"] = Value::from(2);
        t["error"] = Value::Null;
    }
    tx.execute(
        "UPDATE download_tasks SET json=? WHERE uid=?",
        params![t.to_string(), uid],
    )?;
    Ok(())
}

/// 在同一事务中重新核实每项状态，陈旧窗口不能重新启动已完成的下载。
pub fn change_queue_batch(
    db: &mut Connection,
    targets: &[(String, String)],
    resume: bool,
) -> Result<Vec<(String, String)>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut changed = Vec::new();
    for (source, work) in targets {
        let uid = format!("{source}:{work}");
        let mut item = match task(&tx, &uid, source, work) {
            Ok((_, item)) => item,
            Err(Error::Unavailable) => continue,
            Err(other) => return Err(other),
        };
        let eligible = match item["status"].as_i64() {
            Some(0 | 1) => !resume,
            Some(2 | 4) => resume,
            _ => false,
        };
        if eligible && item["deletingChapters"].is_null() {
            write_queue_status(&tx, &uid, &mut item, resume)?;
            changed.push((source.clone(), work.clone()));
        }
    }
    tx.commit()?;
    Ok(changed)
}
pub fn record_failure(
    db: &mut Connection,
    source: &str,
    work: &str,
    selection: Option<&Value>,
    error: Option<&str>,
) -> Result<bool> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let uid = format!("{source}:{work}");
    let (_, mut t) = task(&tx, &uid, source, work)?;
    let current = queued(&t) && selection.is_none_or(|choice| t["videoSelection"] == *choice);
    if current {
        t["status"] = Value::from(4);
        t["activeChapter"] = Value::Null;
        t["error"] = error
            .filter(|code| !code.trim().is_empty())
            .map(Value::from)
            .unwrap_or(Value::Null);
        tx.execute(
            "UPDATE download_tasks SET json=? WHERE uid=?",
            params![t.to_string(), uid],
        )?;
    }
    tx.commit()?;
    Ok(current)
}

/// 仅记录单个章节失败，不阻断同作品其余待下载章节继续执行。
pub fn record_chapter_failure(
    db: &mut Connection,
    source: &str,
    work: &str,
    chapter: &str,
    selection: Option<&Value>,
    error: Option<&str>,
) -> Result<bool> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let uid = format!("{source}:{work}");
    let (_, mut t) = task(&tx, &uid, source, work)?;
    let current = queued(&t) && selection.is_none_or(|choice| t["videoSelection"] == *choice);
    if current {
        let code = error
            .filter(|c| !c.trim().is_empty())
            .unwrap_or("UNAVAILABLE");
        let mut failed = failed_map_field(&t);
        failed.insert(chapter.to_owned(), Value::from(code));
        t["failedChapters"] = Value::Object(failed);
        if t["activeChapter"].as_str() == Some(chapter) {
            t["activeChapter"] = Value::Null;
        }
        recompute_work_status(&mut t);
        tx.execute(
            "UPDATE download_tasks SET json=? WHERE uid=?",
            params![t.to_string(), uid],
        )?;
    }
    tx.commit()?;
    Ok(current)
}

/// 文件已完整同步后才添加到 completed。重启可重用已写文件，部分章节不会标成完成。
pub fn finish_chapter(
    db: &mut Connection,
    source: &str,
    work: &str,
    chapter: &str,
    bytes: u64,
    video_file: Option<&str>,
    selection: Option<&Value>,
) -> Result<bool> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let uid = format!("{source}:{work}");
    let (_, mut t) = task(&tx, &uid, source, work)?;
    if !queued(&t)
        || selection.is_some_and(|choice| t["videoSelection"] != *choice)
        || !t["chapters"]
            .as_array()
            .is_some_and(|cs| cs.iter().any(|c| c["id"] == chapter))
    {
        return Err(Error::Unavailable);
    }
    if t["completed"].is_null() {
        t["completed"] = serde_json::json!([]);
    }
    if let Some(path) = video_file {
        if t["media"] != "video"
            || !Path::new(path)
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
        {
            return Err(Error::Invalid);
        }
        t["videoFiles"][chapter] = Value::from(path);
    }
    let completed = t["completed"].as_array_mut().ok_or(Error::Invalid)?;
    if !completed.iter().any(|c| c == chapter) {
        completed.push(serde_json::json!(chapter));
        t["bytes"] = Value::from(t["bytes"].as_u64().unwrap_or(0).saturating_add(bytes));
    }
    if t["activeChapter"].as_str() == Some(chapter) {
        t["activeChapter"] = Value::Null;
    }
    let finished = recompute_work_status(&mut t);
    tx.execute(
        "UPDATE download_tasks SET json=? WHERE uid=?",
        params![t.to_string(), uid],
    )?;
    tx.commit()?;
    Ok(finished)
}

#[cfg(test)]
mod multi_chapter_state_tests {
    use super::*;
    use crate::downloads::enqueue_chapters;
    use serde_json::json;

    fn setup_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::desktop::open(&dir.path().join("test.db")).unwrap();
        (dir, db)
    }

    fn enqueue_three(db: &mut Connection, root: &Path) {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        enqueue_chapters(
            &tx,
            "wnacg",
            &json!({"id": "w1", "title": "Work 1"}),
            &[
                json!({"id": "c1", "title": "Ch 1"}),
                json!({"id": "c2", "title": "Ch 2"}),
                json!({"id": "c3", "title": "Ch 3"}),
            ],
            root,
            "comic",
            None,
            1000,
        )
        .unwrap();
        tx.commit().unwrap();
    }

    #[test]
    fn pausing_sibling_chapter_does_not_affect_active_or_other_chapters() {
        let (dir, mut db) = setup_db();
        enqueue_three(&mut db, dir.path());

        set_active_chapter(&mut db, "wnacg", "w1", Some("c1")).unwrap();

        // 暂停非活跃章节 c2：不应中断正在下载的 c1
        let need_cancel = change_chapter_status(&mut db, "wnacg", "w1", Some("c2"), false).unwrap();
        assert!(!need_cancel);

        // c1 完成后，c2 依然保持暂停，plan 只剩下 c3
        let finished = finish_chapter(&mut db, "wnacg", "w1", "c1", 1024, None, None).unwrap();
        assert!(!finished);

        let p = plan(&db, "wnacg", "w1").unwrap();
        let ids: Vec<&str> = p.chapters.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["c3"]);

        let (_, data) = task(&db, "wnacg:w1", "wnacg", "w1").unwrap();
        assert_eq!(data["pausedChapters"], json!(["c2"]));
        assert_eq!(data["status"], json!(0));
    }

    #[test]
    fn pausing_active_chapter_requests_cancel_and_leaves_siblings_runnable() {
        let (dir, mut db) = setup_db();
        enqueue_three(&mut db, dir.path());

        set_active_chapter(&mut db, "wnacg", "w1", Some("c1")).unwrap();
        let need_cancel = change_chapter_status(&mut db, "wnacg", "w1", Some("c1"), false).unwrap();
        assert!(need_cancel);

        // c2、c3 依然可被接力执行
        let p = plan(&db, "wnacg", "w1").unwrap();
        let ids: Vec<&str> = p.chapters.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["c2", "c3"]);
    }

    #[test]
    fn resuming_single_chapter_keeps_other_paused_chapters_paused() {
        let (dir, mut db) = setup_db();
        enqueue_three(&mut db, dir.path());

        // 整体暂停后只恢复 c2
        let need_cancel = change_chapter_status(&mut db, "wnacg", "w1", None, false).unwrap();
        assert!(need_cancel);
        assert!(plan(&db, "wnacg", "w1").is_err());

        change_chapter_status(&mut db, "wnacg", "w1", Some("c2"), true).unwrap();
        let p = plan(&db, "wnacg", "w1").unwrap();
        let ids: Vec<&str> = p.chapters.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["c2"]);

        let (_, data) = task(&db, "wnacg:w1", "wnacg", "w1").unwrap();
        assert_eq!(data["pausedChapters"], json!(["c1", "c3"]));
    }

    #[test]
    fn single_chapter_failure_does_not_block_remaining_chapters() {
        let (dir, mut db) = setup_db();
        enqueue_three(&mut db, dir.path());

        set_active_chapter(&mut db, "wnacg", "w1", Some("c1")).unwrap();
        let recorded =
            record_chapter_failure(&mut db, "wnacg", "w1", "c1", None, Some("TIMEOUT")).unwrap();
        assert!(recorded);

        // c2 和 c3 仍然可以继续执行
        let p = plan(&db, "wnacg", "w1").unwrap();
        let ids: Vec<&str> = p.chapters.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["c2", "c3"]);

        // 仅重试 c1 时不会影响其他状态
        change_chapter_status(&mut db, "wnacg", "w1", Some("c1"), true).unwrap();
        let p2 = plan(&db, "wnacg", "w1").unwrap();
        let ids2: Vec<&str> = p2.chapters.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids2, vec!["c1", "c2", "c3"]);
    }

    #[test]
    fn mid_flight_enqueued_chapter_is_picked_up_by_next_plan() {
        let (dir, mut db) = setup_db();
        {
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap();
            enqueue_chapters(
                &tx,
                "wnacg",
                &json!({"id": "w1", "title": "Work 1"}),
                &[json!({"id": "c1", "title": "Ch 1"})],
                dir.path(),
                "comic",
                None,
                1000,
            )
            .unwrap();
            tx.commit().unwrap();
        }
        set_active_chapter(&mut db, "wnacg", "w1", Some("c1")).unwrap();

        // c1 正在下载期间追加 c2
        {
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap();
            enqueue_chapters(
                &tx,
                "wnacg",
                &json!({"id": "w1", "title": "Work 1"}),
                &[json!({"id": "c2", "title": "Ch 2"})],
                dir.path(),
                "comic",
                None,
                1001,
            )
            .unwrap();
            tx.commit().unwrap();
        }

        let finished = finish_chapter(&mut db, "wnacg", "w1", "c1", 512, None, None).unwrap();
        assert!(!finished);
        let p = plan(&db, "wnacg", "w1").unwrap();
        let ids: Vec<&str> = p.chapters.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["c2"]);
    }
}
