fn main() {
    // sqlx::migrate! embeds the directory, including newly added releases.
    println!("cargo:rerun-if-changed=migrations");
}
