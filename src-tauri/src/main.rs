// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "windows")]
    {
        use std::env;
        use std::os::windows::ffi::OsStrExt;

        extern "system" {
            fn SetDefaultDllDirectories(DirectoryFlags: u32) -> i32;
            fn AddDllDirectory(lpPathName: *const u16) -> *const std::ffi::c_void;
        }

        const LOAD_LIBRARY_SEARCH_DEFAULT_DIRS: u32 = 0x00001000;
        const LOAD_LIBRARY_SEARCH_USER_DIRS: u32 = 0x00000400;
        const LOAD_LIBRARY_SEARCH_APPLICATION_DIR: u32 = 0x00000200;

        // 1. Try to find bundled GStreamer resources first (Portable Mode)
        let exe_path = env::current_exe().unwrap_or_default();
        let exe_dir = exe_path.parent().unwrap_or_else(|| std::path::Path::new("."));
        
        // Log startup to a file for debugging distribution issues
        let mut log_path = exe_dir.to_path_buf();
        log_path.push("muziso_startup.log");
        
        // Redirect stdout and stderr to the log file for release builds
        #[cfg(not(debug_assertions))]
        {
            if let Ok(log_file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&log_path)
            {
                use std::os::windows::io::AsRawHandle;
                let handle = log_file.as_raw_handle();
                unsafe {
                    use windows::Win32::System::Console::{SetStdHandle, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
                    let _ = SetStdHandle(STD_OUTPUT_HANDLE, windows::Win32::Foundation::HANDLE(handle as _));
                    let _ = SetStdHandle(STD_ERROR_HANDLE, windows::Win32::Foundation::HANDLE(handle as _));
                }
            }
        }

        let _ = std::fs::OpenOptions::new().create(true).append(true).open(&log_path).and_then(|mut f| {
            use std::io::Write;
            writeln!(f, "\n--- MUZISO STARTUP: {:?} ---", std::time::SystemTime::now())?;
            writeln!(f, "EXE Dir: {:?}", exe_dir)
        });

        let bin_candidates = vec![
            exe_dir.join("gstreamer").join("bin"),
            exe_dir.join("resources").join("gstreamer").join("bin"),
            exe_dir.join("gstreamer"),
            exe_dir.join("resources").join("gstreamer"),
            exe_dir.to_path_buf(),
        ];

        let mut found_gst_bin: Option<std::path::PathBuf> = None;
        for candidate in &bin_candidates {
            if candidate.join("gstreamer-1.0-0.dll").exists() {
                found_gst_bin = Some(candidate.clone());
                break;
            }
        }

        let plugin_candidates = vec![
            exe_dir.join("gstreamer").join("plugins"),
            exe_dir.join("resources").join("gstreamer").join("plugins"),
            exe_dir.join("plugins"),
            exe_dir.join("gstreamer"),
            exe_dir.join("resources").join("gstreamer"),
            exe_dir.to_path_buf(),
        ];

        let mut found_gst_plugins: Option<std::path::PathBuf> = None;
        for candidate in &plugin_candidates {
            if candidate.exists() {
                if candidate.file_name().and_then(|n| n.to_str()) == Some("plugins") ||
                   std::fs::read_dir(candidate).map(|entries| entries.filter_map(Result::ok).any(|e| e.path().extension().and_then(|ext| ext.to_str()) == Some("dll"))).unwrap_or(false)
                {
                    found_gst_plugins = Some(candidate.clone());
                    break;
                }
            }
        }

        // Clean up known incompatible or broken plugin DLLs before GStreamer initializes
        if let Some(ref plugins_dir) = found_gst_plugins {
            let bad_plugins = [
                "gsttensordecoders.dll",
                "gstanalyticsoverlay.dll",
                "gstburn.dll",
                "gstrsanalytics.dll",
                "gstpython.dll",
            ];
            for bad_plugin in &bad_plugins {
                let bad_path = plugins_dir.join(bad_plugin);
                if bad_path.exists() {
                    let _ = std::fs::remove_file(&bad_path);
                }
            }
        }

        unsafe {
            SetDefaultDllDirectories(
                LOAD_LIBRARY_SEARCH_DEFAULT_DIRS
                | LOAD_LIBRARY_SEARCH_USER_DIRS
                | LOAD_LIBRARY_SEARCH_APPLICATION_DIR
            );

            let exe_wide: Vec<u16> = exe_dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
            AddDllDirectory(exe_wide.as_ptr());

            if let Some(ref gst_bin) = found_gst_bin {
                if gst_bin != exe_dir {
                    let bin_wide: Vec<u16> = gst_bin.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
                    AddDllDirectory(bin_wide.as_ptr());
                }
            }
        }

        if let Ok(current_path) = env::var("PATH") {
            let mut path_additions = vec![exe_dir.to_string_lossy().to_string()];
            if let Some(ref gst_bin) = found_gst_bin {
                if gst_bin != exe_dir {
                    path_additions.push(gst_bin.to_string_lossy().to_string());
                }
            }
            let new_path = format!("{};{}", path_additions.join(";"), current_path);
            env::set_var("PATH", new_path);
        }

        if let Some(ref gst_plugins) = found_gst_plugins {
            let plugins_str = gst_plugins.to_string_lossy().to_string().replace("\\", "/");
            env::set_var("GST_PLUGIN_PATH", &plugins_str);
            let _ = std::fs::OpenOptions::new().append(true).open(&log_path).and_then(|mut f| {
                use std::io::Write;
                writeln!(f, "GST_PLUGIN_PATH set to: {}", plugins_str)
            });
        }

        let gio_candidates = vec![
            exe_dir.join("gstreamer").join("gio").join("modules"),
            exe_dir.join("resources").join("gstreamer").join("gio").join("modules"),
            exe_dir.join("gio").join("modules"),
        ];
        for gio_dir in gio_candidates {
            if gio_dir.exists() {
                env::set_var("GIO_EXTRA_MODULES", gio_dir.to_string_lossy().to_string().replace("\\", "/"));
                break;
            }
        }

        env::set_var("GST_REGISTRY_FORK", "no");

        let mut gst_registry = exe_dir.to_path_buf();
        gst_registry.push("gstreamer_registry.bin");
        env::set_var("GST_REGISTRY", gst_registry.to_string_lossy().to_string().replace("\\", "/"));

        env::set_var("ORC_CODE", "backup");

        env::set_var("OPENSSL_ia32cap", "~0x20000000");

        let mut gst_debug_log = exe_dir.to_path_buf();
        gst_debug_log.push("gstreamer_debug.log");
        env::set_var("GST_DEBUG_FILE", gst_debug_log.to_string_lossy().to_string().replace("\\", "/"));
        env::set_var("GST_DEBUG", "1");

        let _ = std::fs::OpenOptions::new().append(true).open(&log_path).and_then(|mut f| {
            use std::io::Write;
            writeln!(f, "SUCCESS: Configured GStreamer paths: BIN={:?}, PLUGINS={:?}", found_gst_bin, found_gst_plugins)?;
            writeln!(f, "Initializing GStreamer engine...")?;
            f.sync_all()
        });

        if let Err(e) = gstreamer::init() {
            let _ = std::fs::OpenOptions::new().append(true).open(&log_path).and_then(|mut f| {
                use std::io::Write;
                writeln!(f, "CRITICAL: gstreamer::init() failed: {}", e)?;
                f.sync_all()
            });
        } else {
            // Warm up essential playback plugins into RAM at startup to eliminate initial playback DLL loading stalls
            let _ = gstreamer::ElementFactory::make("souphttpsrc").build();
            let _ = gstreamer::ElementFactory::make("typefind").build();
            let _ = gstreamer::ElementFactory::make("matroskademux").build();
            let _ = gstreamer::ElementFactory::make("qtdemux").build();
            let _ = gstreamer::ElementFactory::make("opusdec").build();
            let _ = gstreamer::ElementFactory::make("audioconvert").build();
            let _ = gstreamer::ElementFactory::make("wasapisink").build();

            let _ = std::fs::OpenOptions::new().append(true).open(&log_path).and_then(|mut f| {
                use std::io::Write;
                writeln!(f, "SUCCESS: GStreamer engine initialized and essential plugins pre-loaded.")?;
                f.sync_all()
            });
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Err(e) = gstreamer::init() {
            eprintln!("CRITICAL: gstreamer::init() failed: {}", e);
        }
    }

    let exe_path = std::env::current_exe().unwrap_or_default();
    let exe_dir = exe_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    let log_path = exe_dir.join("muziso_startup.log");
    
    let _ = std::fs::OpenOptions::new().append(true).open(&log_path).and_then(|mut f| {
        use std::io::Write;
        writeln!(f, "Handing off to tauri::run()...")
    });

    muziso_lib::run();
}
