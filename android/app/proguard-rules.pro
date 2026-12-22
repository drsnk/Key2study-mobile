# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Keep WebView @JavascriptInterface methods for KeyToStudyBridge
-keepattributes JavascriptInterface
-keepclassmembers class com.keytostudy.app.MainActivity$KeyToStudyBridge {
    @android.webkit.JavascriptInterface public *;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Capacitor bridge and plugins
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }

# Keep line numbers for crash stack traces
-keepattributes SourceFile,LineNumberTable

