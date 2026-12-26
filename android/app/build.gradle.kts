plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// La firma viene del entorno. Sin ella no hay versión instalable para el equipo:
// Android solo actualiza una app, y conserva sus datos, si la firma es la misma.
val firma: String? = System.getenv("RANAV_FIRMA")

android {
    namespace = "io.github.renecsc.ranav"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.renecsc.ranav"
        minSdk = 26
        targetSdk = 36
        versionCode = 2
        versionName = "0.2.0"
    }
    buildFeatures { buildConfig = true }
    if (firma != null) signingConfigs.create("equipo") {
        storeFile = file(firma)
        storePassword = System.getenv("RANAV_FIRMA_CLAVE")
        keyAlias = "ranav"
        keyPassword = System.getenv("RANAV_FIRMA_CLAVE")
    }
    buildTypes {
        debug { applicationIdSuffix = ".prueba" }
        release { signingConfig = signingConfigs.findByName("equipo") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    // La interfaz es la misma del sitio: docs/, generada con `npm run build:pages`.
    androidResources { ignoreAssetsPattern = "!.nojekyll" }
}

kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }

val web = tasks.register<Sync>("copiaWeb") {
    from(rootDir.resolve("../docs")) { exclude("*.apk") }
    into(layout.buildDirectory.dir("web/www"))
}
android.sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("web"))
tasks.named("preBuild") { dependsOn(web) }

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-ktx:1.16.0")
}
