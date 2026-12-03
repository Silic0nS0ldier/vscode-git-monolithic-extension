use filetime::FileTime;
use gix_index::State;
use gix_index::decode::Options;
use gix_index::entry::Flags;
use gix_index::hash::Kind;
use wasm_bindgen::prelude::*;

#[cfg(target_arch = "wasm32")]
mod wasm_runtime;

fn parse_error_message(kind: &core::num::IntErrorKind) -> &'static str {
    use core::num::IntErrorKind::*;
    match kind {
        Empty => "cannot parse integer from empty string",
        InvalidDigit => "invalid digit found in string",
        PosOverflow => "number too large to fit in target type",
        NegOverflow => "number too small to fit in target type",
        Zero => "number would be zero for non-zero type",
        _ => "failed to parse integer",
    }
}

#[wasm_bindgen]
pub fn from_str_radix(src: &str, radix: u32) -> Result<u32, JsValue> {
    if !(2..=36).contains(&radix) {
        return Err(JsValue::from_str(
            "from_str_radix_int: must lie in the range `[2, 36]`",
        ));
    }
    u32::from_str_radix(src, radix).map_err(|e| JsValue::from_str(parse_error_message(e.kind())))
}

#[wasm_bindgen]
pub fn git_index_shared_checksum(data: &[u8]) -> Result<Option<String>, JsValue> {
    index_shared_checksum(data).map_err(|error| JsValue::from_str(&error))
}

fn index_shared_checksum(data: &[u8]) -> Result<Option<String>, String> {
    let (state, _) = decode_index(data, None)?;
    Ok(state
        .link()
        .filter(|link| !link.shared_index_checksum.is_null())
        .map(|link| link.shared_index_checksum.to_string()))
}

#[wasm_bindgen]
pub fn git_index_semantic_digest(
    data: &[u8],
    shared_index: Option<Box<[u8]>>,
) -> Result<String, JsValue> {
    semantic_digest(data, shared_index.as_deref()).map_err(|error| JsValue::from_str(&error))
}

fn semantic_digest(data: &[u8], shared_index: Option<&[u8]>) -> Result<String, String> {
    let (state, kind) = decode_index(data, None)?;
    let merged_entries = match state.link() {
        Some(link) if !link.shared_index_checksum.is_null() => {
            let shared_data = shared_index.ok_or_else(|| {
                format!(
                    "git split index requires sharedindex.{}",
                    link.shared_index_checksum
                )
            })?;
            let (shared, _) = decode_index(shared_data, Some((kind, link.shared_index_checksum)))?;
            if state.resolve_undo().is_some() || shared.resolve_undo().is_some() {
                return conservative_digest(kind, data, Some(shared_data));
            }
            Some(dissolve_split_index(&state, &shared)?)
        }
        _ => None,
    };
    if state.resolve_undo().is_some() {
        return conservative_digest(kind, data, None);
    }

    let mut hasher = gix_index::hash::hasher(kind);
    hasher.update(b"git-index-semantic-v1");
    let persistent_flags =
        Flags::ASSUME_VALID | Flags::INTENT_TO_ADD | Flags::SKIP_WORKTREE | Flags::STAGE_MASK;
    if let Some(entries) = merged_entries {
        hasher.update(&(entries.len() as u64).to_be_bytes());
        for entry in entries {
            hash_entry(&mut hasher, &entry.path, entry.mode, &entry.id, entry.flags);
        }
    } else {
        hasher.update(&(state.entries().len() as u64).to_be_bytes());
        for entry in state.entries() {
            hash_entry(
                &mut hasher,
                entry.path(&state),
                entry.mode.bits(),
                entry.id.as_bytes(),
                entry.flags.intersection(persistent_flags).bits(),
            );
        }
    }

    hasher
        .try_finalize()
        .map(|digest| digest.to_string())
        .map_err(|error| error.to_string())
}

fn conservative_digest(
    kind: Kind,
    index: &[u8],
    shared_index: Option<&[u8]>,
) -> Result<String, String> {
    let mut hasher = gix_index::hash::hasher(kind);
    hasher.update(b"git-index-conservative-v1");
    hasher.update(index);
    if let Some(shared_index) = shared_index {
        hasher.update(shared_index);
    }
    hasher
        .try_finalize()
        .map(|digest| digest.to_string())
        .map_err(|error| error.to_string())
}

fn hash_entry(hasher: &mut gix_index::hash::Hasher, path: &[u8], mode: u32, id: &[u8], flags: u32) {
    hasher.update(&(path.len() as u64).to_be_bytes());
    hasher.update(path);
    hasher.update(&mode.to_be_bytes());
    hasher.update(id);
    hasher.update(&flags.to_be_bytes());
}

struct SemanticEntry {
    path: Vec<u8>,
    mode: u32,
    id: Vec<u8>,
    flags: u32,
}

fn semantic_entries(state: &State) -> Vec<SemanticEntry> {
    let persistent_flags =
        Flags::ASSUME_VALID | Flags::INTENT_TO_ADD | Flags::SKIP_WORKTREE | Flags::STAGE_MASK;
    state
        .entries()
        .iter()
        .map(|entry| SemanticEntry {
            path: entry.path(state).to_vec(),
            mode: entry.mode.bits(),
            id: entry.id.as_bytes().to_vec(),
            flags: entry.flags.intersection(persistent_flags).bits(),
        })
        .collect()
}

fn dissolve_split_index(split: &State, shared: &State) -> Result<Vec<SemanticEntry>, String> {
    let Some(link) = split.link() else {
        return Ok(semantic_entries(split));
    };
    let Some(bitmaps) = &link.bitmaps else {
        return Ok(semantic_entries(split));
    };

    let mut deleted = Vec::new();
    if bitmaps
        .delete
        .for_each_set_bit(|index| {
            deleted.push(index);
            Some(())
        })
        .is_none()
    {
        return Err("git split index has a malformed delete bitmap".into());
    }

    let mut replacements = Vec::new();
    if bitmaps
        .replace
        .for_each_set_bit(|index| {
            replacements.push(index);
            Some(())
        })
        .is_none()
    {
        return Err("git split index has a malformed replace bitmap".into());
    }
    if deleted.iter().any(|deleted| replacements.contains(deleted)) {
        return Err("git split index entry is both replaced and deleted".into());
    }

    let mut entries = semantic_entries(shared);
    let split_entries = semantic_entries(split);
    let replacement_count = replacements.len();
    if replacement_count > split_entries.len() {
        return Err("git split index lacks replacement entries".into());
    }
    for (replacement, split_entry) in replacements.into_iter().zip(&split_entries) {
        let shared_entry = entries
            .get_mut(replacement)
            .ok_or_else(|| "git split index replacement exceeds shared index".to_string())?;
        if !split_entry.path.is_empty() {
            return Err("git split index replacement unexpectedly contains a path".into());
        }
        let path = std::mem::take(&mut shared_entry.path);
        *shared_entry = SemanticEntry {
            path,
            ..copy_entry(split_entry)
        };
    }
    if deleted.iter().any(|index| *index >= entries.len()) {
        return Err("git split index deletion exceeds shared index".into());
    }
    let encoded_replacement_count = split_entries
        .iter()
        .take_while(|entry| entry.path.is_empty())
        .count();
    if encoded_replacement_count != replacement_count {
        return Err("git split index replacement count disagrees with its entries".into());
    }
    for index in deleted {
        entries[index].flags |= Flags::REMOVE.bits();
    }
    entries.extend(split_entries.into_iter().skip(replacement_count));
    entries.retain(|entry| !Flags::from_bits_retain(entry.flags).contains(Flags::REMOVE));
    entries.sort_by(|lhs, rhs| {
        lhs.path.cmp(&rhs.path).then(
            (lhs.flags & Flags::STAGE_MASK.bits()).cmp(&(rhs.flags & Flags::STAGE_MASK.bits())),
        )
    });
    Ok(entries)
}

fn copy_entry(entry: &SemanticEntry) -> SemanticEntry {
    SemanticEntry {
        path: entry.path.clone(),
        mode: entry.mode,
        id: entry.id.clone(),
        flags: entry.flags,
    }
}

fn decode_index(
    data: &[u8],
    expected: Option<(Kind, gix_index::hash::ObjectId)>,
) -> Result<(State, Kind), String> {
    let options = Options {
        thread_limit: Some(1),
        alloc_limit_bytes: Some(256 * 1024 * 1024),
        expected_checksum: expected.map(|(_, checksum)| checksum),
        ..Options::default()
    };
    let mut errors = Vec::new();
    let kinds = match expected {
        Some((kind, _)) => vec![kind],
        None => vec![Kind::Sha1, Kind::Sha256],
    };
    for kind in kinds {
        match State::from_bytes(data, FileTime::from_unix_time(0, 0), kind, options) {
            Ok((state, _)) => return Ok((state, kind)),
            Err(err) => errors.push(err.to_string()),
        }
    }
    Err(format!(
        "failed to decode git index as SHA-1 or SHA-256: {}",
        errors.join("; ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index_with_stat(stat_value: u32, oid_byte: u8, oid_len: usize) -> Vec<u8> {
        let mut data = b"DIRC".to_vec();
        data.extend_from_slice(&2_u32.to_be_bytes());
        data.extend_from_slice(&1_u32.to_be_bytes());
        for value in [stat_value, 0, stat_value, 0, 1, 2, 0o100644, 1000, 1000, 5] {
            data.extend_from_slice(&value.to_be_bytes());
        }
        data.extend(std::iter::repeat_n(oid_byte, oid_len));
        let entry_start = 12;
        data.extend_from_slice(&11_u16.to_be_bytes());
        data.extend_from_slice(b"tracked.txt\0");
        while (data.len() - entry_start) % 8 != 0 {
            data.push(0);
        }
        data.extend(std::iter::repeat_n(0, oid_len));
        data
    }

    #[test]
    fn it_works() {
        let result = u32::from_str_radix("12", 8).unwrap();
        assert_eq!(result, 10);
        let err = u32::from_str_radix("ff", 8).unwrap_err();
        assert_eq!(
            parse_error_message(err.kind()),
            "invalid digit found in string"
        );
    }

    #[test]
    fn semantic_index_digest_ignores_stat_data() {
        let before = semantic_digest(&index_with_stat(1, 1, 20), None).unwrap();
        let after = semantic_digest(&index_with_stat(2, 1, 20), None).unwrap();
        assert_eq!(before, after);
    }

    #[test]
    fn semantic_index_digest_detects_oid_changes() {
        let before = semantic_digest(&index_with_stat(1, 1, 20), None).unwrap();
        let after = semantic_digest(&index_with_stat(1, 2, 20), None).unwrap();
        assert_ne!(before, after);
    }

    #[test]
    fn semantic_index_digest_supports_sha256_indexes() {
        let before = semantic_digest(&index_with_stat(1, 1, 32), None).unwrap();
        let after = semantic_digest(&index_with_stat(2, 1, 32), None).unwrap();
        assert_eq!(before, after);
    }
}
