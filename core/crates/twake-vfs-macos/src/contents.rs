//! What the full-text index reads on macOS (ADR 028): the edits not sent yet, and the files that macOS holds in the Twake
//! Drive folder.
//!
//! macOS puts a downloaded file in its place after the answer of the service, and frees it when it wants. The indexer looks
//! at the file itself, at the last moment, and never has it downloaded (`twake_index::sandbox::set_io_idle`).

use serde_json::json;
use std::fs::{File, Metadata};
use std::io::{BufReader, copy, sink};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use twake_core::fulltext::LocalContent;
use twake_core::store::Store;
use twake_core::util::Md5Writer;
use twake_index::indexer::Contents;
use twake_service::engine::Shared;
use twake_service::rpc;

pub struct FolderContents {
    store: Mutex<Store>,
    shared: Arc<Shared>,
}

impl FolderContents {
    pub fn new(store: Store, shared: Arc<Shared>) -> Self {
        Self {
            store: Mutex::new(store),
            shared,
        }
    }

    /// The file, if it is on this Mac. The database gives no path to what macOS holds: it is in the folder, under the
    /// names the Finder shows.
    fn file(&self, lc: &LocalContent) -> Option<PathBuf> {
        let path = if lc.path.is_empty() {
            let store = self.store.lock().unwrap();
            rpc::shown_at(&store, &self.shared, &json!({"id": lc.id})).ok()?
        } else {
            PathBuf::from(&lc.path)
        };
        let known = std::fs::symlink_metadata(&path).ok()?;
        (known.is_file() && known.len() == lc.size && !freed(&known)).then_some(path)
    }
}

impl Contents for FolderContents {
    fn candidates(&self, store: &Store) -> twake_index::Result<Vec<LocalContent>> {
        let mut all = store.local_contents()?;
        if self.shared.mountpoint.lock().unwrap().is_none() {
            all.retain(|lc| !lc.path.is_empty()); // the user has not allowed the folder yet
        }
        Ok(all)
    }

    fn present(&self, lc: &LocalContent) -> bool {
        self.file(lc).is_some()
    }

    fn locate(&self, lc: &LocalContent) -> Option<PathBuf> {
        let path = self.file(lc)?;
        // Another version may be there: changed by an application a moment ago, or not replaced yet by macOS.
        (!lc.path.is_empty() || md5(&path).is_ok_and(|md5| md5 == lc.md5)).then_some(path)
    }
}

/// The name and the size are there, not the content.
#[cfg(target_os = "macos")]
fn freed(known: &Metadata) -> bool {
    const SF_DATALESS: u32 = 0x4000_0000; // sys/stat.h
    std::os::macos::fs::MetadataExt::st_flags(known) & SF_DATALESS != 0
}

#[cfg(not(target_os = "macos"))]
fn freed(_: &Metadata) -> bool {
    false
}

fn md5(path: &Path) -> std::io::Result<String> {
    let mut to = Md5Writer::new(sink());
    copy(
        &mut BufReader::with_capacity(1 << 18, File::open(path)?),
        &mut to,
    )?;
    Ok(to.finish().1)
}
