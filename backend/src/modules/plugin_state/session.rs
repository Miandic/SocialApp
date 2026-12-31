use super::*;
use chrono::Utc;
use serde::Serialize;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Disconnect {
    #[default]
    Wait,
    Transfer,
    End,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Overflow {
    #[default]
    Reject,
    DropOldest,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(super) struct Rights {
    pub write: bool,
    pub emit: bool,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Player {
    user_id: Uuid,
    #[serde(flatten)]
    rights: Rights,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Rules {
    max_players: usize,
    open: bool,
    #[serde(flatten)]
    rights: Rights,
    on_disconnect: Disconnect,
    overflow: Overflow,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Patch {
    max_players: Option<usize>,
    open: Option<bool>,
    write: Option<bool>,
    emit: Option<bool>,
    on_disconnect: Option<Disconnect>,
    overflow: Option<Overflow>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Session {
    author_id: Uuid,
    host_id: Uuid,
    participants: Vec<Player>,
    rules: Rules,
    ended: bool,
    last_seen: i64,
}

const MAX_PLAYERS: usize = 64;

impl Session {
    pub fn new(author: Uuid) -> Self {
        Self {
            author_id: author,
            host_id: author,
            participants: vec![Player {
                user_id: author,
                rights: Rights::default(),
            }],
            rules: Rules {
                max_players: MAX_PLAYERS,
                open: true,
                rights: Rights::default(),
                on_disconnect: Disconnect::Wait,
                overflow: Overflow::Reject,
            },
            ended: false,
            last_seen: Utc::now().timestamp(),
        }
    }

    pub fn view(&self) -> Value {
        let mut result = json!(self);
        result.as_object_mut().unwrap().remove("lastSeen");
        if let Some(index) = self
            .participants
            .iter()
            .position(|p| p.user_id == self.host_id)
        {
            result["participants"][index]["write"] = json!(true);
            result["participants"][index]["emit"] = json!(true);
        }
        result
    }

    pub fn overflow(&self) -> Overflow {
        self.rules.overflow
    }

    pub fn require_host(&self, user: Uuid) -> AppResult<()> {
        if self.ended || self.host_id != user {
            return Err(AppError::Forbidden);
        }
        Ok(())
    }

    pub fn permit(&self, user: Uuid, emit: bool) -> AppResult<()> {
        if !self.ended
            && (self.host_id == user
                || self.participants.iter().any(|p| {
                    p.user_id == user && if emit { p.rights.emit } else { p.rights.write }
                }))
        {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn expire(&mut self, now: i64) -> bool {
        if self.ended || now - self.last_seen < 30 {
            return false;
        }
        match self.rules.on_disconnect {
            Disconnect::End => self.ended = true,
            Disconnect::Transfer => {
                let Some(next) = self.participants.iter().find(|p| p.user_id != self.host_id)
                else {
                    return false;
                };
                self.host_id = next.user_id;
                self.last_seen = now;
            }
            Disconnect::Wait => return false,
        }
        true
    }

    pub fn apply(&mut self, user: Uuid, op: &Op) -> AppResult<()> {
        if self.ended {
            return Err(AppError::Conflict("Session ended".into()));
        }
        let now = Utc::now().timestamp();
        match op {
            Op::Join => {
                if self.participants.iter().any(|p| p.user_id == user) {
                    return Ok(());
                }
                if !self.rules.open {
                    return Err(AppError::Forbidden);
                }
                if self.participants.len() >= self.rules.max_players {
                    return Err(AppError::Conflict("Session full".into()));
                }
                self.participants.push(Player {
                    user_id: user,
                    rights: self.rules.rights,
                });
            }
            Op::Leave => {
                self.participants.retain(|p| p.user_id != user);
                if self.host_id == user {
                    if let Some(next) = self.participants.first() {
                        self.host_id = next.user_id;
                        self.last_seen = now;
                    } else {
                        self.ended = true
                    }
                }
            }
            _ => {
                self.require_host(user)?;
                match op {
                    Op::Configure { rules } => {
                        let current = &mut self.rules;
                        if let Some(max) = rules.max_players {
                            if !(self.participants.len()..=MAX_PLAYERS).contains(&max) {
                                return Err(invalid("Invalid maxPlayers"));
                            }
                            current.max_players = max;
                        }
                        if let Some(open) = rules.open {
                            current.open = open
                        }
                        if let Some(write) = rules.write {
                            current.rights.write = write
                        }
                        if let Some(emit) = rules.emit {
                            current.rights.emit = emit
                        }
                        if let Some(policy) = rules.on_disconnect {
                            current.on_disconnect = policy
                        }
                        if let Some(overflow) = rules.overflow {
                            current.overflow = overflow
                        }
                    }
                    Op::SetPermissions { user_id, rights } => {
                        self.participants
                            .iter_mut()
                            .find(|p| p.user_id == *user_id)
                            .ok_or_else(|| invalid("Unknown participant"))?
                            .rights = *rights;
                    }
                    Op::TransferHost { user_id } => {
                        if !self.participants.iter().any(|p| p.user_id == *user_id) {
                            return Err(invalid("Unknown participant"));
                        }
                        self.host_id = *user_id;
                    }
                    Op::End => self.ended = true,
                    Op::Heartbeat => (),
                    _ => return Err(invalid("Unknown session operation")),
                }
                self.last_seen = now;
            }
        }
        Ok(())
    }
}
