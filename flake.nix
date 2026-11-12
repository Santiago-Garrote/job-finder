{
  description = "job-finder: automated job search, CV tailoring and auto-apply";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs =
    { nixpkgs, flake-utils, ... }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs { inherit system; };

        # The phone app (apps/android). The Android SDK is unfree and needs its license
        # accepted: only in this import, so the default shell stays free-only.
        androidPkgs = import nixpkgs {
          inherit system;
          config = {
            allowUnfree = true;
            android_sdk.accept_license = true;
          };
        };
        # Keep in step with apps/android/app/build.gradle.kts (compileSdk, buildToolsVersion).
        buildTools = "37.0.0";
        android = androidPkgs.androidenv.composeAndroidPackages {
          platformVersions = [ "37.0" ];
          buildToolsVersions = [ buildTools ];
          includeEmulator = false;
          includeSystemImages = false;
          includeNDK = false;
          includeSources = false;
        };
        sdk = "${android.androidsdk}/libexec/android-sdk";
        jdk = androidPkgs.jdk17;
        # Gradle from nixpkgs (no wrapper jar in the repo). Gradle downloads its own aapt2, a
        # generic Linux binary that doesn't run on NixOS: point it at the SDK's patched one.
        gradle = androidPkgs.writeShellScriptBin "gradle" ''
          exec ${androidPkgs.gradle_9}/bin/gradle \
            -Pandroid.aapt2FromMavenOverride=${sdk}/build-tools/${buildTools}/aapt2 "$@"
        '';
      in
      {
        devShells.default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_22
            pkgs.pnpm
            pkgs.postgresql_17
            pkgs.typst
            pkgs.playwright-driver.browsers
          ];
          # Playwright's downloaded browsers don't run on NixOS; use nixpkgs' build.
          # Keep the npm `playwright` version in sync with pkgs.playwright-driver.version.
          PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
          PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
          PLAYWRIGHT_DRIVER_VERSION = pkgs.playwright-driver.version;
        };

        # `nix develop .#android -c gradle -p apps/android assembleDebug`
        devShells.android = androidPkgs.mkShell {
          packages = [
            android.androidsdk # sdkmanager, adb
            jdk
            gradle
          ];
          ANDROID_HOME = sdk;
          ANDROID_SDK_ROOT = sdk;
          JAVA_HOME = "${jdk}";
        };
      }
    );
}
