use std::{fs::File, io::Read, path::Path};

use anyhow::{ensure, Context, Result};
use diffract_mls_wire::{MAX_FILE_BYTES, MAX_FILE_CIPHERTEXT_BYTES};
use dryoc::constants::{
    CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_ABYTES as OVERHEAD,
    CRYPTO_SECRETSTREAM_XCHACHA20POLY1305_HEADERBYTES as HEADER_BYTES,
};
use dryoc::dryocstream::{DryocStream, Header, Key, Tag};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

const CHUNK: usize = 64 * 1024;
const DOMAIN: &[u8] = b"Diffract/MLS/v1/file";

#[derive(Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub id: Uuid,
    pub name: String,
    pub size: usize,
    key: [u8; 32],
}

impl Drop for Manifest {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

pub fn seal_file(group: Uuid, path: &Path) -> Result<(Manifest, Vec<u8>)> {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .context("Choose a file with a valid name")?;
    let mut bytes = Zeroizing::new(vec![]);
    File::open(path)?
        .take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    seal(group, name, &bytes)
}

fn seal(group: Uuid, name: &str, bytes: &[u8]) -> Result<(Manifest, Vec<u8>)> {
    let mut manifest = Manifest {
        id: Uuid::new_v4(),
        name: name.into(),
        size: bytes.len(),
        key: [0; 32],
    };
    manifest.validate()?;
    OsRng.fill_bytes(&mut manifest.key);
    let key = Key::from(manifest.key);
    let (mut stream, header): (_, Header) = DryocStream::init_push(&key);
    let header_bytes: &[u8] = header.as_ref();
    let mut out = header_bytes.to_vec();
    let chunks = bytes.len().div_ceil(CHUNK).max(1);
    for index in 0..chunks {
        let chunk = &bytes[index * CHUNK..((index + 1) * CHUNK).min(bytes.len())];
        let tag = if index + 1 == chunks {
            Tag::Final
        } else {
            Tag::Message
        };
        let sealed = stream
            .push_to_vec(
                chunk,
                Some(&associated_data(group, manifest.id, index)),
                tag,
            )
            .context("Encrypt attachment chunk")?;
        out.extend_from_slice(&sealed);
    }
    Ok((manifest, out))
}

impl Manifest {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.size <= MAX_FILE_BYTES && !self.id.is_nil(),
            "Invalid secure attachment size or identifier"
        );
        ensure!(
            !self.name.is_empty()
                && self.name.len() <= 255
                && !matches!(self.name.as_str(), "." | "..")
                && !self
                    .name
                    .chars()
                    .any(|ch| ch.is_control() || matches!(ch, '/' | '\\' | ':')),
            "Invalid secure attachment name"
        );
        Ok(())
    }

    pub fn open(&self, group: Uuid, ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        self.validate()?;
        let chunks = self.size.div_ceil(CHUNK).max(1);
        ensure!(
            ciphertext.len() <= MAX_FILE_CIPHERTEXT_BYTES
                && ciphertext.len() == HEADER_BYTES + self.size + chunks * OVERHEAD,
            "Incomplete secure attachment"
        );
        let header = Header::from(<[u8; HEADER_BYTES]>::try_from(&ciphertext[..HEADER_BYTES])?);
        let key = Key::from(self.key);
        let mut stream = DryocStream::init_pull(&key, &header);
        let mut plaintext = Zeroizing::new(Vec::with_capacity(self.size));
        let mut pos = HEADER_BYTES;
        for index in 0..chunks {
            let size = (self.size - plaintext.len()).min(CHUNK);
            let end = pos + size + OVERHEAD;
            let (chunk, tag) = stream
                .pull_to_vec(
                    &ciphertext[pos..end],
                    Some(&associated_data(group, self.id, index)),
                )
                .context("Attachment authentication failed")?;
            let chunk = Zeroizing::new(chunk);
            let expected = if index + 1 == chunks {
                Tag::Final
            } else {
                Tag::Message
            };
            ensure!(
                tag == expected && chunk.len() == size,
                "Invalid secure attachment frame"
            );
            plaintext.extend_from_slice(&chunk);
            pos = end;
        }
        Ok(plaintext)
    }
}

fn associated_data(group: Uuid, file: Uuid, index: usize) -> Vec<u8> {
    [
        DOMAIN,
        group.as_bytes(),
        file.as_bytes(),
        &(index as u32).to_be_bytes(),
    ]
    .concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_checks_chunks_final_tag_and_group_before_opening() -> Result<()> {
        let group = Uuid::new_v4();
        let bytes = (0..CHUNK * 2 + 11)
            .map(|index| (index % 127) as u8)
            .collect::<Vec<_>>();
        let (manifest, mut sealed) = seal(group, "файл.bin", &bytes)?;
        assert_eq!(manifest.open(group, &sealed)?.as_slice(), &bytes);
        ensure!(manifest.open(Uuid::new_v4(), &sealed).is_err());
        ensure!(manifest.open(group, &sealed[..sealed.len() - 1]).is_err());
        sealed[HEADER_BYTES + CHUNK / 2] ^= 1;
        ensure!(manifest.open(group, &sealed).is_err());
        let (empty, sealed) = seal(group, "empty.txt", b"")?;
        ensure!(empty.open(group, &sealed)?.is_empty());
        Ok(())
    }
}
