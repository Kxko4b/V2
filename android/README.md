# Android app migrated from Kxko-brief

The Android project is copied into `android/`. It is the native WebView shell for the V2 website and includes background cycling detection/tracking, the study/quiz activities, voice playback, Firebase push registration, the update installer, and tests.

## Build locally

```sh
cd android
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

## GitHub Actions / in-app APK updates

The V2 workflow builds an APK on `main` and uploads it as an artifact. Publishing a GitHub Release for in-app updates requires the same permanent signing key as the existing installed app. Add the following repository Actions secrets in V2:

- `KXKO_KEYSTORE_B64`: Base64 contents of the existing permanent keystore.
- `KXKO_KEYSTORE_PASSWORD`: Existing keystore/key password.

Without these, the workflow deliberately builds only a debug-signed APK and skips release publishing; that APK will not update an existing installation signed with the permanent key.

The updater in the migrated project checks releases in `Kxko4b/V2`.
