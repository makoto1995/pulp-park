// Keep automatic queries separate from explicitly requested multilingual searches.
export function normalizeSearchTranslation(word: string | undefined, locale: string) {
  const term = word?.trim();
  if (!term || term.length > 512 || /[\u0000-\u001f\u007f-\u009f]/.test(term)) return undefined;
  return locale === 'en' && /^tik tok$/i.test(term) ? 'tiktok' : term;
}

export const knownTranslations: Record<string, Record<string,string>> = {
  "抖音": {"en": "tiktok", "ja": "ティックトック", "ko": "틱톡"},
  "原神": {"en": "genshin impact", "ja": "原神", "ko": "원신"},
  "牛头人": {"en": "ntr", "ja": "寝取り"},
  "黑丝": {"en": "black stockings", "ja": "黒スト"},
  "白丝": {"en": "white stockings", "ja": "白スト"},
  "丝袜": {"en": "stockings", "ja": "ストッキング"},
  "女仆": {"en": "maid", "ja": "メイド"},
  "人妻": {"en": "milf", "ja": "人妻"},
  "无码": {"en": "uncensored", "ja": "無修正"},
  "步兵": {"en": "uncensored", "ja": "無修正"},
  "有码": {"en": "censored"},
  "骑兵": {"en": "censored"},
  "里番": {"en": "hentai"},
  "本子": {"en": "doujinshi"},
  "巨乳": {"en": "big breasts"},
  "百合": {"en": "yuri"},
  "耽美": {"en": "yaoi"},
  "中文字幕": {"en": "chinese subtitle"},
};
