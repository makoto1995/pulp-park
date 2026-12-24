<div dir="rtl">

# المنصات والتثبيت

تأكد من اختيار المنصة ونوع الحزمة المناسبين قبل التنزيل؛ راجع [الصفحة الرئيسية](README.md) و[صفحة الإصدارات على GitHub](https://github.com/makoto1995/pulp-park/releases).

مشروع **PulpPark** مستلهم ومُتفرّع من **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**، ويوحّد أنظمة **Windows وLinux وAndroid** على نواة Rust خالصة + Tauri v2 (`clients/web/src-tauri`) بواجهة متجاوبة واحدة وتجربة موحدة لـ «الاشتراكات / المكتبة / المصادر / الإعدادات».

<a id="windows"></a>

## Windows (x64)

- **الحزمة**: ملف `.exe` محمول ومستقل `PulpPark-<version>-windows-x64.exe` يعتمد على WebView2 مع نوافذ أصلية لتسجيل الدخول والألعاب. يتطلب وجود **Microsoft Edge WebView2 Runtime** على النظام؛ وعند غيابه أو تعذّر تشغيله يعرض التطبيق تنبيهاً يوضح السبب مع رابط التنزيل الرسمي من Microsoft.
- **مجلد البيانات**: يُحفظ افتراضيًا في `%LOCALAPPDATA%\PulpPark` (مع الاحتفاظ التلقائي بمجلد `HentaiPark` السابق إن وُجد). ضع ملفًا فارغًا باسم `portable.flag` بجانب التطبيق لتفعيل الوضع المحمول (`data/`) أو اضبط `PULPPARK_DATA_DIR`.

<a id="linux"></a>

## Linux (x86_64)

- **الحزمة**: ملف `PulpPark-<version>-linux-x86_64.AppImage` محمول (يعتمد على WebKitGTK 4.1 / GTK3):
  ```sh
  chmod +x PulpPark-*-linux-x86_64.AppImage
  ./PulpPark-*-linux-x86_64.AppImage
  ```
- **مجلد البيانات**: يستخدم `$XDG_DATA_HOME/pulp-park` و`$XDG_CACHE_HOME/pulp-park` (مع التوافق التلقائي مع `hentai-park` السابق)، ويدعم `portable.flag` و`PULPPARK_DATA_DIR`.
- **دليل البناء**: راجع [دليل تطوير Web وTauri](../../web/DEVELOPMENT.md).

<a id="android"></a>

## Android (7.0+)

- **المعرّف والتوقيع المستقلان**: يستخدم معرّف الحزمة **`io.pulppark.app`** وشهادة توقيع ذاتية مستقلة (`CN=Kann`) تتيح التثبيت بجانب التطبيق الأصلي والتحديث المباشر مع حفظ البيانات.
- **خيارات APK**:
  - `PulpPark-<version>-android-arm64-v8a.apk`: **موصى به لمعظم الهواتف** (~62 ميجابايت)؛
  - `PulpPark-<version>-android-universal.apk`: يضم `arm64-v8a` و`x86_64` (مناسب للمحاكيات).
- **تسجيل الدخول**: يتحقق `SiteAuthActivity` من الجلسة ويزامن ملفات Cookie و`localStorage` قبل إغلاق نافذة تسجيل الدخول، ويعرض رسالة واضحة عند الحاجة إلى إكمال الدخول أو ضبط الوكيل.

<a id="web"></a>

## إصدار الويب المستضاف ذاتيًا

يمكن تشغيله محليًا أو عبر Docker لمستخدم واحد، مع اشتراط بيانات اعتماد للوصول عن بُعد وتفضيل HTTPS؛ راجع [دليل نشر الويب](../../../clients/web/DEPLOYMENT.md). لنقل البيانات بين الأجهزة صدّر نسخة احتياطية مشفرة `.parkbak` من الإعدادات ← النسخ الاحتياطي.

## بخصوص iOS وmacOS والتطبيقات الأصلية

أُزيلت التطبيقات الأصلية القديمة في هذا التفرّع للتركيز على تجربة Tauri v2 الموحدة والويب المستضاف ذاتيًا. إذا كنت تحتاج إلى إصدارات iOS أو macOS أو التطبيقات الأصلية، تفضل بزيارة المستودع الأصلي: **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**.

</div>
