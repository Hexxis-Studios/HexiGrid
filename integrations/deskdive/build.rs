fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("linux") => {
            println!("cargo:rerun-if-changed=src/focus.c");
            let mut build = cc::Build::new();
            for lib in ["atspi-2", "gobject-2.0", "x11"] {
                build.includes(
                    pkg_config::probe_library(lib)
                        .expect("Linux desktop headers")
                        .include_paths,
                );
            }
            build.file("src/focus.c").compile("focus");
        }
        Ok("macos") => {
            println!("cargo:rerun-if-changed=src/focus.m");
            cc::Build::new().file("src/focus.m").compile("focus");
            println!("cargo:rustc-link-lib=framework=ApplicationServices");
        }
        _ => {}
    }
}
