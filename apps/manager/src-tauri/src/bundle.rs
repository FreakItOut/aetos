use std::fs;
use std::path::Path;

/// Kopiert das Server-Bundle rekursiv nach `target` (idempotent).
/// Vorhandene `.env`/`Caddyfile`/`manager.json` bleiben unangetastet, weil sie
/// nicht Teil des Bundles sind.
pub fn prepare(source: &Path, target: &Path) -> Result<(), String> {
    if !source.is_dir() {
        return Err(format!(
            "Server-Bundle fehlt: {} (scripts/manager-bundle.mjs ausführen).",
            source.display()
        ));
    }
    fs::create_dir_all(target).map_err(|error| format!("dataDir anlegen: {error}"))?;
    copy_dir(source, target)?;
    Ok(())
}

fn copy_dir(source: &Path, target: &Path) -> Result<(), String> {
    for entry in fs::read_dir(source).map_err(|error| format!("Bundle lesen: {error}"))? {
        let entry = entry.map_err(|error| format!("Bundle-Eintrag: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Bundle-Typ: {error}"))?;
        let from = entry.path();
        let to = target.join(entry.file_name());
        if file_type.is_dir() {
            fs::create_dir_all(&to).map_err(|error| format!("Ordner anlegen: {error}"))?;
            copy_dir(&from, &to)?;
        } else if file_type.is_file() {
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent).map_err(|error| format!("Ordner anlegen: {error}"))?;
            }
            fs::copy(&from, &to).map_err(|error| {
                format!("Kopieren {} → {}: {error}", from.display(), to.display())
            })?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn copies_tree_and_is_idempotent() {
        let base = std::env::temp_dir().join(format!("nexus-bundle-test-{}", std::process::id()));
        let source = base.join("source");
        let target = base.join("target");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(source.join("infra")).unwrap();
        fs::write(source.join("infra/compose.yml"), "services: {}\n").unwrap();
        fs::write(source.join("root.txt"), "eins").unwrap();

        prepare(&source, &target).unwrap();
        assert_eq!(
            fs::read_to_string(target.join("infra/compose.yml")).unwrap(),
            "services: {}\n"
        );
        // Lokale Datei bleibt erhalten.
        let mut local = fs::File::create(target.join(".env")).unwrap();
        local.write_all(b"SECRET=1\n").unwrap();
        drop(local);

        prepare(&source, &target).unwrap();
        assert_eq!(
            fs::read_to_string(target.join(".env")).unwrap(),
            "SECRET=1\n"
        );
        assert!(prepare(&base.join("fehlt"), &target).is_err());
        let _ = fs::remove_dir_all(&base);
    }
}
