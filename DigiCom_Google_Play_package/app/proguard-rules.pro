# Preserve JavascriptInterface methods for DigiCom Native Android WebView Bridge
-keepclassmembers class com.digiroys.digicom.** {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
-keep class com.digiroys.digicom.LauncherActivity$DigiComJsBridge { *; }
