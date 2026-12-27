fn main() {
    #[cfg(feature = "desktop")]
    {
        // Keep cargo build/run usable without a separate frontend command.
        for path in [
            "../src",
            "icons",
            "../tsconfig.json",
            "../scripts/build-ui.ts",
            "../../../package.json",
            "../../../pnpm-lock.yaml",
            "../../../packages/protocol/src",
            "../../../packages/protocol/scripts/build.ts",
            "../../../packages/protocol/tsconfig.json",
        ] {
            println!("cargo:rerun-if-changed={path}");
        }
        let status = std::process::Command::new("node")
            .arg("../scripts/build-ui.ts")
            .status()
            .expect("Node.js is required to compile the native TypeScript UI");
        assert!(status.success(), "Native TypeScript UI compilation failed");
        tauri_build::build();
    }
}
