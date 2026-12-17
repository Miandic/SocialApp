use std::{io::Read, time::Duration};

use anyhow::{bail, ensure, Context, Result};
use diffract_mls_wire::{
    Binary, CreateGroup, DeviceWelcome, Directory, Event, Frame, Group, KeyPackage, PairingMailbox,
    PublicDevice, Reservation, EVENT_PAGE, MAX_FILE_CIPHERTEXT_BYTES, WELCOME_PAGE,
};
use reqwest::{
    blocking::{Client, Response},
    redirect::Policy,
    Method, StatusCode, Url,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

const PREFIX: &str = "/api/e2e/v1";
const MAX_REPLY: u64 = 24 * 1024 * 1024;

#[derive(Clone, Deserialize)]
pub struct User {
    pub id: Uuid,
    pub username: String,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    user: User,
}

pub struct Relay {
    client: Client,
    origin: String,
    user: User,
    access: Zeroizing<String>,
    refresh: Zeroizing<String>,
}

impl Relay {
    pub fn login(server: &str, login: &str, password: &str) -> Result<Self> {
        let url =
            Url::parse(server.trim()).context("Enter a server URL with http:// or https://")?;
        let loopback = match url.host() {
            Some(url::Host::Ipv4(address)) => address.is_loopback(),
            Some(url::Host::Ipv6(address)) => address.is_loopback(),
            Some(url::Host::Domain("localhost")) => true,
            _ => false,
        };
        ensure!(
            url.scheme() == "https" || (url.scheme() == "http" && loopback),
            "Use HTTPS outside a local loopback test server"
        );
        ensure!(
            url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path() == "/",
            "Enter the server origin without credentials or a path"
        );
        let origin = url.origin().ascii_serialization();
        let client = Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(12))
            .build()?;
        #[derive(Serialize)]
        struct Login<'a> {
            login: &'a str,
            password: &'a str,
        }
        let tokens: Tokens = read(
            client
                .post(format!("{origin}/api/auth/login"))
                .json(&Login { login, password })
                .send()
                .context("Connect to the Diffract server")?,
        )?;
        Ok(Self {
            client,
            origin,
            user: tokens.user,
            access: Zeroizing::new(tokens.access_token),
            refresh: Zeroizing::new(tokens.refresh_token),
        })
    }

    pub fn account(&self) -> Uuid {
        self.user.id
    }
    pub fn username(&self) -> &str {
        &self.user.username
    }
    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub fn logout(&self) -> Result<()> {
        #[derive(Serialize)]
        struct Refresh<'a> {
            refresh_token: &'a str,
        }
        let response = self
            .client
            .post(format!("{}/api/auth/logout/session", self.origin))
            .json(&Refresh {
                refresh_token: self.refresh.as_str(),
            })
            .send()?;
        ensure!(
            response.status().is_success(),
            "The relay did not confirm logout"
        );
        Ok(())
    }

    fn call<T: DeserializeOwned, B: Serialize + ?Sized>(
        &mut self,
        method: Method,
        path: &str,
        body: Option<&B>,
    ) -> Result<T> {
        let response = self.authorized(|relay| {
            let mut request = relay
                .client
                .request(method.clone(), format!("{}{path}", relay.origin))
                .bearer_auth(relay.access.as_str());
            if let Some(body) = body {
                request = request.json(body);
            }
            request.send().context("Contact the Diffract relay")
        })?;
        read(response)
    }

    fn authorized(&mut self, request: impl Fn(&Self) -> Result<Response>) -> Result<Response> {
        let response = request(self)?;
        if response.status() != StatusCode::UNAUTHORIZED {
            return Ok(response);
        }
        #[derive(Serialize)]
        struct Refresh<'a> {
            refresh_token: &'a str,
        }
        let tokens: Tokens = read(
            self.client
                .post(format!("{}/api/auth/refresh", self.origin))
                .json(&Refresh {
                    refresh_token: self.refresh.as_str(),
                })
                .send()?,
        )?;
        ensure!(
            tokens.user.id == self.user.id,
            "Server changed the authenticated account"
        );
        self.access = Zeroizing::new(tokens.access_token);
        self.refresh = Zeroizing::new(tokens.refresh_token);
        request(self)
    }

    pub fn profile(&mut self, username: &str) -> Result<User> {
        ensure!(
            (3..=30).contains(&username.len())
                && username
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_'),
            "Enter a valid Diffract username"
        );
        self.call(Method::GET, &format!("/api/users/{username}"), None::<&()>)
    }

    pub fn directory(&mut self, account: Uuid) -> Result<Directory> {
        self.call(
            Method::GET,
            &format!("{PREFIX}/accounts/{account}/directory"),
            None::<&()>,
        )
    }

    pub fn register(&mut self, device: &Directory) -> Result<Directory> {
        self.call(Method::POST, &format!("{PREFIX}/directory"), Some(device))
    }

    pub fn package_count(&mut self) -> Result<i64> {
        self.call(Method::GET, &format!("{PREFIX}/packages"), None::<&()>)
    }

    pub fn upload_packages(&mut self, packages: &[KeyPackage]) -> Result<()> {
        self.call(Method::POST, &format!("{PREFIX}/packages"), Some(packages))
    }

    pub fn reserve(&mut self, peer: Uuid, reservation: Uuid) -> Result<KeyPackage> {
        self.call(
            Method::POST,
            &format!("{PREFIX}/accounts/{peer}/packages/reserve"),
            Some(&Reservation {
                request: reservation,
            }),
        )
    }

    pub fn create(&mut self, group: &CreateGroup) -> Result<Group> {
        self.call(Method::POST, &format!("{PREFIX}/groups"), Some(group))
    }

    pub fn public_device(&mut self, account: Uuid) -> Result<Option<PublicDevice>> {
        self.call(
            Method::GET,
            &format!("{PREFIX}/accounts/{account}/additional-device"),
            None::<&()>,
        )
    }

    pub fn publish_device(&mut self, device: &PublicDevice) -> Result<PublicDevice> {
        self.call(Method::POST, &format!("{PREFIX}/devices"), Some(device))
    }

    pub fn device_package_count(&mut self, device: Uuid) -> Result<i64> {
        self.call(
            Method::GET,
            &format!("{PREFIX}/devices/{device}/packages"),
            None::<&()>,
        )
    }

    pub fn upload_device_packages(&mut self, device: Uuid, packages: &[KeyPackage]) -> Result<()> {
        self.call(
            Method::POST,
            &format!("{PREFIX}/devices/{device}/packages"),
            Some(packages),
        )
    }

    pub fn reserve_device_package(
        &mut self,
        device: Uuid,
        reservation: Uuid,
    ) -> Result<Option<KeyPackage>> {
        self.call(
            Method::POST,
            &format!("{PREFIX}/devices/{device}/packages/reserve"),
            Some(&Reservation {
                request: reservation,
            }),
        )
    }

    pub fn device_welcomes(&mut self, device: Uuid) -> Result<Vec<DeviceWelcome>> {
        let url = format!("{PREFIX}/devices/{device}/welcomes");
        let mut path = url.clone();
        let mut after = None;
        let mut result = Vec::new();
        loop {
            let page: Vec<DeviceWelcome> = self.call(Method::GET, &path, None::<&()>)?;
            ensure!(
                page.len() <= WELCOME_PAGE,
                "The relay exceeded the MLS Welcome page size"
            );
            let last = page.len() < WELCOME_PAGE;
            for welcome in page {
                let id = welcome.group.creation.group;
                ensure!(
                    after.is_none_or(|cursor| cursor < id),
                    "The relay reordered the MLS Welcome catalog"
                );
                after = Some(id);
                result.push(welcome);
            }
            if last {
                return Ok(result);
            }
            path = format!("{url}?after={}", after.context("Missing Welcome cursor")?);
        }
    }

    pub fn start_pairing(&mut self, session: Uuid) -> Result<()> {
        self.call(
            Method::POST,
            &format!("{PREFIX}/pairings/{session}"),
            None::<&()>,
        )
    }

    pub fn pairing(&mut self, session: Uuid) -> Result<PairingMailbox> {
        self.call(
            Method::GET,
            &format!("{PREFIX}/pairings/{session}"),
            None::<&()>,
        )
    }

    pub fn request_pairing(&mut self, session: Uuid, packet: &Binary) -> Result<()> {
        self.call(
            Method::PUT,
            &format!("{PREFIX}/pairings/{session}/request"),
            Some(packet),
        )
    }

    pub fn approve_pairing(&mut self, session: Uuid, packet: &Binary) -> Result<()> {
        self.call(
            Method::PUT,
            &format!("{PREFIX}/pairings/{session}/approval"),
            Some(packet),
        )
    }

    pub fn groups(&mut self) -> Result<Vec<Group>> {
        let mut path = format!("{PREFIX}/groups");
        let mut after = None;
        let mut groups = vec![];
        loop {
            let page: Vec<Group> = self.call(Method::GET, &path, None::<&()>)?;
            let last_page = page.len() < EVENT_PAGE;
            ensure!(
                page.len() <= EVENT_PAGE,
                "The relay exceeded the MLS group page size"
            );
            for entry in page {
                ensure!(
                    after.is_none_or(|cursor| cursor < entry.creation.group),
                    "The relay repeated or reordered the MLS group catalog"
                );
                after = Some(entry.creation.group);
                groups.push(entry);
            }
            if last_page {
                return Ok(groups);
            }
            path = format!(
                "{PREFIX}/groups?after={}",
                after.context("Missing group cursor")?
            );
        }
    }

    pub fn read(&mut self, group: Uuid, after: i64) -> Result<Vec<Event>> {
        self.call(
            Method::GET,
            &format!("{PREFIX}/groups/{group}/events?after={after}"),
            None::<&()>,
        )
    }

    pub fn send(&mut self, group: Uuid, frame: &Frame) -> Result<Event> {
        self.call(
            Method::POST,
            &format!("{PREFIX}/groups/{group}/events"),
            Some(frame),
        )
    }

    pub fn upload_file(&mut self, group: Uuid, file: Uuid, encrypted: &[u8]) -> Result<()> {
        let response = self.authorized(|relay| {
            Ok(relay
                .client
                .put(format!(
                    "{}{PREFIX}/groups/{group}/files/{file}",
                    relay.origin
                ))
                .bearer_auth(relay.access.as_str())
                .body(encrypted.to_vec())
                .send()?)
        })?;
        successful(&response)
    }

    pub fn download_file(&mut self, group: Uuid, file: Uuid) -> Result<Vec<u8>> {
        let response = self.authorized(|relay| {
            Ok(relay
                .client
                .get(format!(
                    "{}{PREFIX}/groups/{group}/files/{file}",
                    relay.origin
                ))
                .bearer_auth(relay.access.as_str())
                .send()?)
        })?;
        successful(&response)?;
        let mut ciphertext = vec![];
        response
            .take(MAX_FILE_CIPHERTEXT_BYTES as u64 + 1)
            .read_to_end(&mut ciphertext)?;
        ensure!(
            ciphertext.len() <= MAX_FILE_CIPHERTEXT_BYTES,
            "The relay sent an oversized attachment"
        );
        Ok(ciphertext)
    }
}

fn successful(response: &Response) -> Result<()> {
    if !response.status().is_success() {
        bail!(
            "Diffract relay returned HTTP {}",
            response.status().as_u16()
        );
    }
    Ok(())
}

fn read<T: DeserializeOwned>(response: Response) -> Result<T> {
    successful(&response)?;
    let mut body = Zeroizing::new(vec![]);
    response.take(MAX_REPLY + 1).read_to_end(&mut body)?;
    ensure!(
        body.len() as u64 <= MAX_REPLY,
        "Diffract relay response is too large"
    );
    serde_json::from_slice(&body).context("Invalid Diffract relay response")
}
