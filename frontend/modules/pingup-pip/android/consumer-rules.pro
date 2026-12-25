# PingUpCallService finds it by name
-keep class app.pingup.pip.ScreenShareStop { *; }
# PingUpScreenModule reads the running screen capture by field name
-keep class com.oney.WebRTCModule.WebRTCModule { *; }
-keep class com.oney.WebRTCModule.GetUserMediaImpl { *; }
-keep class com.oney.WebRTCModule.GetUserMediaImpl$TrackPrivate { *; }
-keep class com.oney.WebRTCModule.ScreenCaptureController { *; }
