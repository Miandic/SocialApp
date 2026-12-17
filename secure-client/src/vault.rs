use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

use anyhow::{anyhow, ensure, Context, Result};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use serde::{de::DeserializeOwned, Serialize};
use zeroize::Zeroizing;

const MAGIC: &[u8] = b"diffract-vault-v1\0";
const MAX_FILE: u64 = 128 * 1024 * 1024;
const NONCE_BYTES: usize = 24;

pub struct Vault {
    path: PathBuf,
    key: Zeroizing<[u8; 32]>,
    _lock: File,
}

impl Vault {
    pub fn open(path: &Path) -> Result<Self> {
        let lock = lock(path)?;
        let entry = os_entry(path)?;
        let key = match entry.get_secret() {
            Ok(secret) => {
                let secret = Zeroizing::new(secret);
                secret
                    .as_slice()
                    .try_into()
                    .map_err(|_| anyhow!("Invalid vault key in the OS key store"))?
            }
            Err(keyring::Error::NoEntry) if !path.exists() => {
                let mut key = Zeroizing::new([0u8; 32]);
                OsRng.fill_bytes(key.as_mut());
                entry
                    .set_secret(key.as_ref())
                    .context("Store vault key in the OS key store")?;
                *key
            }
            Err(error) => return Err(error).context("Open vault key from the OS key store"),
        };
        Ok(Self {
            path: path.into(),
            key: Zeroizing::new(key),
            _lock: lock,
        })
    }

    #[doc(hidden)]
    pub fn with_test_key(path: &Path, key: [u8; 32]) -> Result<Self> {
        Ok(Self {
            path: path.into(),
            key: Zeroizing::new(key),
            _lock: lock(path)?,
        })
    }

    pub fn read<T: DeserializeOwned>(&self) -> Result<Option<T>> {
        let input = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let mut bytes = vec![];
        input.take(MAX_FILE + 1).read_to_end(&mut bytes)?;
        ensure!(
            bytes.len() as u64 <= MAX_FILE,
            "Vault exceeds supported size"
        );
        let payload = bytes
            .strip_prefix(MAGIC)
            .context("Unsupported vault format")?;
        ensure!(payload.len() > NONCE_BYTES, "Incomplete vault");
        let (nonce, ciphertext) = payload.split_at(NONCE_BYTES);
        let cipher = XChaCha20Poly1305::new((&*self.key).into());
        let plaintext = Zeroizing::new(
            cipher
                .decrypt(
                    XNonce::from_slice(nonce),
                    Payload {
                        msg: ciphertext,
                        aad: MAGIC,
                    },
                )
                .map_err(|_| anyhow!("Could not authenticate the local vault"))?,
        );
        Ok(Some(
            ciborium::from_reader(plaintext.as_slice()).context("Read vault state")?,
        ))
    }

    pub fn write<T: Serialize>(&self, state: &T) -> Result<()> {
        let mut plaintext = Zeroizing::new(vec![]);
        ciborium::into_writer(state, &mut *plaintext)?;
        ensure!(
            plaintext.len() as u64 + (MAGIC.len() + NONCE_BYTES + 16) as u64 <= MAX_FILE,
            "Vault exceeds supported size"
        );
        let mut nonce = [0u8; NONCE_BYTES];
        OsRng.fill_bytes(&mut nonce);
        let cipher = XChaCha20Poly1305::new((&*self.key).into());
        let ciphertext = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &plaintext,
                    aad: MAGIC,
                },
            )
            .map_err(|_| anyhow!("Could not encrypt local vault"))?;
        let parent = self.path.parent().context("Vault path has no parent")?;
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        staged.write_all(MAGIC)?;
        staged.write_all(&nonce)?;
        staged.write_all(&ciphertext)?;
        staged.as_file().sync_all()?;
        staged.persist(&self.path).context("Replace local vault")?;
        #[cfg(unix)]
        if let Ok(directory) = File::open(parent) {
            // The replacement is already committed. A sync failure here cannot safely roll it back.
            let _ = directory.sync_all();
        }
        Ok(())
    }
}

fn os_entry(path: &Path) -> Result<keyring::Entry> {
    let parent = path
        .parent()
        .context("Vault path has no parent")?
        .canonicalize()?;
    let canonical = parent.join(path.file_name().context("Vault path has no file name")?);
    let namespace = hex::encode(crate::protocol::hash(
        canonical.as_os_str().as_encoded_bytes(),
    ));
    Ok(keyring::Entry::new("org.diffract.secure.v1", &namespace)?)
}

fn lock(path: &Path) -> Result<File> {
    fs::create_dir_all(path.parent().context("Vault path has no parent")?)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path.with_extension("lock"))?;
    lock.try_lock()
        .map_err(|_| anyhow!("This secure profile is already open"))?;
    Ok(lock)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoint_is_encrypted_and_only_one_writer_can_open_it() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("state");
        let key = [42; 32];
        let secret = "local MLS state and history";
        let vault = Vault::with_test_key(&path, key)?;
        vault.write(&secret)?;
        ensure!(Vault::with_test_key(&path, key).is_err());
        let bytes = fs::read(&path)?;
        ensure!(!bytes
            .windows(secret.len())
            .any(|bytes| bytes == secret.as_bytes()));
        drop(vault);
        let wrong_key = Vault::with_test_key(&path, [0; 32])?;
        ensure!(wrong_key.read::<String>().is_err());
        drop(wrong_key);
        assert_eq!(
            Vault::with_test_key(&path, key)?
                .read::<String>()?
                .as_deref(),
            Some(secret)
        );
        Ok(())
    }

    #[test]
    #[cfg(windows)]
    fn windows_credential_store_reopens_vault() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("credential-fixture.vault");
        let entry = os_entry(&path)?;
        let attempt = (|| -> Result<()> {
            let first = Vault::open(&path)?;
            first.write(&"credential fixture")?;
            drop(first);
            assert_eq!(
                Vault::open(&path)?.read::<String>()?.as_deref(),
                Some("credential fixture")
            );
            Ok(())
        })();
        let cleanup = entry.delete_credential();
        attempt?;
        cleanup?;
        Ok(())
    }
}
