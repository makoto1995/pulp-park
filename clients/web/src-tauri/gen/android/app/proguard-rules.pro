# Keep @JavascriptInterface methods for Android bridge
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class io.pulppark.app.** { *; }
