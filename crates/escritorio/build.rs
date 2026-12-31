fn main() {
    #[cfg(windows)]
    winresource::WindowsResource::new().set_icon("../../windows/ranav.ico").set("FileDescription", "RAnav").set("ProductName", "RAnav").compile().expect("recursos");
}
