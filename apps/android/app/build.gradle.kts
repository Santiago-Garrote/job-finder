plugins {
    id("com.android.application")
}

android {
    namespace = "dev.jobfinder.phone"
    // Keep in step with flake.nix (platformVersions, buildTools): the SDK there is read-only.
    compileSdk = 37
    buildToolsVersion = "37.0.0"

    defaultConfig {
        applicationId = "dev.jobfinder.phone"
        minSdk = 30
        targetSdk = 37
        versionCode = 2
        versionName = "0.2.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.all {
            // The protocol check against a real phone server (PhoneServerIT) runs only when
            // pointed at one: PHONE_IT_URL=http://127.0.0.1:3199/phone PHONE_IT_CODE=<code>.
            it.environment("PHONE_IT_URL", System.getenv("PHONE_IT_URL") ?: "")
            it.environment("PHONE_IT_CODE", System.getenv("PHONE_IT_CODE") ?: "")
            it.environment("PHONE_IT_UNPAIR", System.getenv("PHONE_IT_UNPAIR") ?: "")
            it.environment("PHONE_IT_RESTART", System.getenv("PHONE_IT_RESTART") ?: "")
            it.testLogging { events("passed", "skipped", "failed") }
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.appcompat:appcompat:1.8.0")
    // Material 3 components and dynamic colour (a plain library: no Google Play services).
    implementation("com.google.android.material:material:1.14.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")

    testImplementation("junit:junit:4.13.2")
    // Android's org.json is a stub in JVM tests; the real one stands in for it.
    testImplementation("org.json:json:20260814")
}
