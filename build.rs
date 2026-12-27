fn main() {
    println!("cargo:rerun-if-changed=icon.o");
    let dir = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    println!("cargo:rustc-link-arg-bin=orbita={dir}/icon.o");
}
