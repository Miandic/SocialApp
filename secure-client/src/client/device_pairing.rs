use anyhow::{ensure, Context, Result};
use diffract_mls_wire::{roster as signed, Binary, Directory, PublicDevice};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::{
    pairing::{self, Authorization, Code, Device},
    protocol,
};

use super::SecureClient;

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct DevicePairing {
    authorization: Option<Authorization>,
    pending: Option<Pending>,
}

#[derive(Clone, Serialize, Deserialize)]
enum Pending {
    Managing {
        code: Code,
        approval: Option<Binary>,
    },
    Additional {
        code: Code,
        device: Device,
        request: Binary,
    },
}

impl Pending {
    fn code(&self) -> &Code {
        match self {
            Self::Managing { code, .. } | Self::Additional { code, .. } => code,
        }
    }
}

#[derive(Clone)]
pub struct PairingRequest {
    pub name: String,
    pub fingerprint: String,
    pub challenge: [u8; 32],
}

pub enum PairingView {
    Managing {
        code: Option<Zeroizing<String>>,
        request: Option<PairingRequest>,
        linked: Option<String>,
        delivering_approval: bool,
    },
    Additional {
        fingerprint: String,
        awaiting_approval: bool,
        linked: Option<String>,
    },
}

impl SecureClient {
    pub(super) fn own_directory(&self) -> Result<&Directory> {
        if self.local.identity.is_primary() {
            Ok(&self.local.identity.directory)
        } else {
            Ok(&self
                .local
                .pairing
                .authorization
                .as_ref()
                .context("This device is waiting for approval")?
                .primary)
        }
    }

    pub(super) fn sync_device_roster(&mut self) -> Result<Option<PublicDevice>> {
        let Some(authorized) = &self.local.pairing.authorization else {
            return Ok(None);
        };
        let paired = authorized.device()?;
        let account = self.relay.account();
        let directory = authorized.primary.clone();
        let offered = self.relay.public_device(account)?;
        let own = &self.local.identity;
        if let Some(publication) = offered {
            signed::additional(&directory, &publication)?;
            ensure!(
                publication.device == paired.id() && publication.key == paired.key(),
                "Published roster differs from the device confirmed during pairing"
            );
            Ok(Some(publication))
        } else if own.is_primary() {
            ensure!(
                directory == own.directory,
                "Pairing belongs to a different managing identity"
            );
            let publication = signed::issue(&directory, paired.id(), paired.key(), |bytes| {
                own.sign_roster(bytes)
            })?;
            ensure!(
                self.relay.publish_device(&publication)? == publication,
                "The relay changed the signed device roster"
            );
            Ok(Some(publication))
        } else {
            Ok(None)
        }
    }

    pub(super) fn require_primary(&self) -> Result<()> {
        ensure!(
            self.local.identity.is_primary(),
            "This action requires the managing device"
        );
        Ok(())
    }

    pub fn begin_pairing(&mut self) -> Result<()> {
        self.require_primary()?;
        self.expire_pairing()?;
        if self.local.pairing.pending.is_none() {
            let code = Code::new(self.relay.origin(), &self.local.identity)?;
            self.change(|local, _| {
                local.pairing.pending = Some(Pending::Managing {
                    code,
                    approval: None,
                });
                Ok(())
            })?;
        }
        self.sync_pairing()
    }

    pub fn submit_pairing_code(&mut self, text: &str, name: &str) -> Result<()> {
        ensure!(
            !self.local.identity.is_primary(),
            "Choose an additional device to enter a pairing code"
        );
        ensure!(
            self.local.pairing.authorization.is_none(),
            "This device is already linked"
        );
        self.expire_pairing()?;
        ensure!(
            self.local.pairing.pending.is_none(),
            "A pairing request is already in progress"
        );
        let code = Code::decode(text, self.relay.origin(), self.relay.account())?;
        let device = Device::candidate(&self.local.identity, name)?;
        let request = pairing::make_request(&code, &self.local.identity, &device)?;
        self.change(|local, _| {
            local.pairing.pending = Some(Pending::Additional {
                code,
                device,
                request,
            });
            Ok(())
        })?;
        self.sync_pairing()
    }

    pub fn confirm_pairing(&mut self, challenge: [u8; 32]) -> Result<()> {
        self.require_primary()?;
        self.expire_pairing()?;
        let Some(Pending::Managing {
            code,
            approval: None,
        }) = self.local.pairing.pending.clone()
        else {
            anyhow::bail!("No pending device request to confirm");
        };
        let packet = self
            .relay
            .pairing(code.session)?
            .request
            .context("Device request is missing")?;
        ensure!(
            protocol::hash(&packet.0) == challenge,
            "Device request changed. Verify its fingerprint again"
        );
        let device = pairing::read_request(&code, &packet)?;
        let authorization = if let Some(previous) = &self.local.pairing.authorization {
            ensure!(previous.device()? == device, "One additional device is already authorized. Retry using the original device and name");
            previous.clone()
        } else {
            Authorization::issue(&self.local.identity, device)?
        };
        let approval = pairing::make_approval(&code, &packet, &authorization)?;
        self.change(|local, _| {
            local.pairing.authorization = Some(authorization);
            local.pairing.pending = Some(Pending::Managing {
                code,
                approval: Some(approval),
            });
            Ok(())
        })?;
        self.pairing_offer = None;
        self.sync_pairing()
    }

    pub fn cancel_pairing(&mut self) -> Result<()> {
        ensure!(
            !matches!(
                self.local.pairing.pending,
                Some(Pending::Managing {
                    approval: Some(_),
                    ..
                })
            ),
            "An approval was already signed and is awaiting delivery"
        );
        self.clear_pairing()
    }

    fn clear_pairing(&mut self) -> Result<()> {
        self.change(|local, _| {
            local.pairing.pending = None;
            Ok(())
        })?;
        self.pairing_offer = None;
        Ok(())
    }

    fn expire_pairing(&mut self) -> Result<()> {
        if let Some(pending) = &self.local.pairing.pending {
            if pending.code().expired()? {
                self.clear_pairing()?;
            }
        }
        Ok(())
    }

    pub(super) fn sync_pairing(&mut self) -> Result<()> {
        self.expire_pairing()?;
        match self.local.pairing.pending.clone() {
            None => {}
            Some(Pending::Managing {
                code,
                approval: None,
            }) => {
                self.pairing_offer = None;
                self.relay.start_pairing(code.session)?;
                if let Some(packet) = self.relay.pairing(code.session)?.request {
                    let device = pairing::read_request(&code, &packet)?;
                    self.pairing_offer = Some(PairingRequest {
                        name: device.name().into(),
                        fingerprint: device.fingerprint(),
                        challenge: protocol::hash(&packet.0),
                    });
                }
            }
            Some(Pending::Managing {
                code,
                approval: Some(approval),
            }) => {
                self.relay.approve_pairing(code.session, &approval)?;
                self.clear_pairing()?;
            }
            Some(Pending::Additional {
                code,
                device,
                request,
            }) => {
                self.relay.request_pairing(code.session, &request)?;
                let mailbox = self.relay.pairing(code.session)?;
                if let Some(packet) = mailbox.approval {
                    ensure!(
                        mailbox.request.as_ref() == Some(&request),
                        "The relay changed the device request"
                    );
                    let authorization = pairing::read_approval(&code, &request, &device, &packet)?;
                    self.change(|local, _| {
                        local.pairing.authorization = Some(authorization);
                        local.pairing.pending = None;
                        Ok(())
                    })?;
                }
            }
        }
        Ok(())
    }

    pub(super) fn safety_code(&self) -> Result<String> {
        if self.local.identity.is_primary() {
            return Ok(protocol::roster(&self.local.identity.directory)?.hex_code());
        }
        self.local
            .pairing
            .authorization
            .as_ref()
            .map(|authorization| Ok(protocol::roster(&authorization.primary)?.hex_code()))
            .transpose()
            .map(Option::unwrap_or_default)
    }

    pub(super) fn pairing_view(&self) -> Result<PairingView> {
        let state = &self.local.pairing;
        let linked = state
            .authorization
            .as_ref()
            .map(|auth| Ok::<_, anyhow::Error>(auth.device()?.name().to_owned()))
            .transpose()?;
        if self.local.identity.is_primary() {
            let (code, delivering_approval) = match &state.pending {
                Some(Pending::Managing {
                    code,
                    approval: None,
                }) => (Some(code.encode()?), false),
                Some(Pending::Managing {
                    approval: Some(_), ..
                }) => (None, true),
                _ => (None, false),
            };
            return Ok(PairingView::Managing {
                code,
                request: self.pairing_offer.clone(),
                linked,
                delivering_approval,
            });
        }
        Ok(PairingView::Additional {
            fingerprint: Device::candidate(&self.local.identity, "This device")?.fingerprint(),
            awaiting_approval: state.pending.is_some(),
            linked,
        })
    }
}
