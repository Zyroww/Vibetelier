use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=atelier.ico");
    println!("cargo:rerun-if-changed=atelier.rc");
    let resource = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR")).join("atelier.res");
    let status = Command::new("rc.exe")
        .arg("/nologo")
        .arg("/fo")
        .arg(&resource)
        .arg("atelier.rc")
        .status()
        .expect("Ouvrir une invite de commandes Visual Studio avec le SDK Windows pour compiler.");
    assert!(status.success(), "Compilation des ressources Windows");
    println!("cargo:rustc-link-arg={}", resource.display());
}
