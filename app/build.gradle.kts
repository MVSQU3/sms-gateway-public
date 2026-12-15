import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.ksp)
}

// Signature du build release (#41, ADR 0017). Aucun secret dans le dépôt : variables d'environnement
// SMSGW_STORE_FILE, SMSGW_STORE_PASSWORD, SMSGW_KEY_ALIAS, SMSGW_KEY_PASSWORD, ou `keystore.properties`
// à la racine (ignoré par git : storeFile, storePassword, keyAlias, keyPassword).
val keystoreProps = Properties().apply {
    rootProject.file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

fun signingValue(env: String, prop: String): String? =
    System.getenv(env)?.takeIf { it.isNotBlank() } ?: keystoreProps.getProperty(prop)?.takeIf { it.isNotBlank() }

val releaseStoreFile = signingValue("SMSGW_STORE_FILE", "storeFile")
val releaseStorePassword = signingValue("SMSGW_STORE_PASSWORD", "storePassword")
val releaseKeyAlias = signingValue("SMSGW_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = signingValue("SMSGW_KEY_PASSWORD", "keyPassword")
val releaseSigningComplete = listOf(releaseStoreFile, releaseStorePassword, releaseKeyAlias, releaseKeyPassword)
    .all { it != null }

android {
    namespace = "com.smsgateway"
    compileSdk = 36

    signingConfigs {
        if (releaseSigningComplete) {
            create("release") {
                storeFile = file(releaseStoreFile!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            // Jamais signé avec la clé debug : sans clé de release, la construction s'arrête (voir plus bas).
            signingConfig = signingConfigs.findByName("release")
            // Pas de réduction de code pour ce premier release : non éprouvée sur Room et OkHttp (à décider).
            isMinifyEnabled = false
        }
    }

    defaultConfig {
        applicationId = "com.smsgateway"
        minSdk = 31
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildFeatures {
        viewBinding = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.material)
    implementation(libs.androidx.constraintlayout)
    implementation(libs.okhttp)
    implementation(libs.androidx.room.runtime)
    ksp(libs.androidx.room.compiler)
    testImplementation(libs.junit)
    testImplementation(libs.org.json)
    androidTestImplementation(libs.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.junit)
}

// Schéma de la base exporté et versionné : référence des futures migrations (ADR 0012).
ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
}

// Un release demandé sans clé complète est refusé : jamais de repli sur la clé debug. Seule une demande
// explicite compte : `assemble` ou `build` (sans clé) ne s'arrêtent pas, leur release reste non signé
// (`app-release-unsigned.apk`, non installable).
gradle.taskGraph.whenReady {
    val explicitRelease = gradle.startParameter.taskNames.any {
        Regex("(^|:)(assemble|bundle|package)Release$").containsMatchIn(it)
    }
    if (explicitRelease && !releaseSigningComplete) {
        throw GradleException(
            "Build release : clé de signature incomplète. Définir SMSGW_STORE_FILE, SMSGW_STORE_PASSWORD, " +
                "SMSGW_KEY_ALIAS et SMSGW_KEY_PASSWORD, ou keystore.properties à la racine (voir docs/deploy.md).",
        )
    }
}

// Le chemin du dépôt contient un caractère non-ASCII : la JVM de test doit lire les chemins en UTF-8.
tasks.withType<Test>().configureEach {
    jvmArgs("-Dfile.encoding=UTF-8", "-Dsun.jnu.encoding=UTF-8")
}
