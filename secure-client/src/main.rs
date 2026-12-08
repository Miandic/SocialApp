#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::mpsc::{self, Receiver, Sender},
    time::{Duration, Instant},
};

use diffract_secure_client::{PairingView, SecureClient, View};
use eframe::egui;
use uuid::Uuid;
use zeroize::Zeroizing;

enum Action {
    Login(String, String, Zeroizing<String>, bool),
    Logout,
    Verify(String, String),
    Create(Vec<Uuid>),
    Accept(Uuid),
    Send(Uuid, String),
    Attach(Uuid, PathBuf),
    Save(Uuid, Uuid, PathBuf),
    BeginPairing,
    EnterPairingCode(Zeroizing<String>, String),
    ConfirmPairing([u8; 32]),
    CancelPairing,
    Sync,
}

#[derive(Default)]
struct Effect {
    select: Option<Uuid>,
    sent: Option<Uuid>,
    notice: Option<String>,
}

struct Reply {
    view: Option<View>,
    effect: Effect,
}

struct App {
    sender: Sender<Action>,
    updates: Receiver<Reply>,
    view: Option<View>,
    active: Option<Uuid>,
    selected_contacts: BTreeSet<Uuid>,
    drafts: BTreeMap<Uuid, String>,
    server: String,
    username: String,
    password: String,
    as_additional: bool,
    pairing_code: Zeroizing<String>,
    device_name: String,
    contact: String,
    code: String,
    busy: bool,
    notice: Option<String>,
    last_sync: Instant,
}

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1050.0, 720.0])
            .with_min_inner_size([720.0, 520.0]),
        ..Default::default()
    };
    eframe::run_native(
        "Diffract Secure Chat",
        options,
        Box::new(|cc| {
            cc.egui_ctx.set_visuals(egui::Visuals::dark());
            let context = cc.egui_ctx.clone();
            let (sender, inbox) = mpsc::channel();
            let (outbox, updates) = mpsc::channel();
            std::thread::spawn(move || worker(inbox, outbox, context));
            Ok(Box::new(App {
                sender,
                updates,
                view: None,
                active: None,
                selected_contacts: BTreeSet::new(),
                drafts: BTreeMap::new(),
                server: std::env::var("DIFFRACT_API_URL")
                    .unwrap_or_else(|_| "http://127.0.0.1:3000".into()),
                username: String::new(),
                password: String::new(),
                as_additional: false,
                pairing_code: Zeroizing::new(String::new()),
                device_name: String::new(),
                contact: String::new(),
                code: String::new(),
                busy: false,
                notice: None,
                last_sync: Instant::now(),
            }))
        }),
    )
}

fn worker(inbox: Receiver<Action>, outbox: Sender<Reply>, context: egui::Context) {
    let mut client = None;
    for action in inbox {
        let outcome = match action {
            Action::Login(server, username, password, additional) => {
                let connected = if additional {
                    SecureClient::connect_additional(&server, &username, &password)
                } else {
                    SecureClient::connect(&server, &username, &password)
                };
                connected.map(|connected| {
                    client = Some(connected);
                    Effect::default()
                })
            }
            Action::Logout => {
                let result = client.take().map(|mut client| client.logout()).transpose();
                result.map(|_| Effect::default())
            }
            other => handle(client.as_mut(), other),
        };
        let mut effect = outcome.unwrap_or_else(|error| Effect {
            notice: Some(error.to_string()),
            ..Effect::default()
        });
        let view = client.as_ref().and_then(|client| match client.view() {
            Ok(view) => Some(view),
            Err(error) => {
                effect.notice = Some(error.to_string());
                None
            }
        });
        if outbox.send(Reply { view, effect }).is_err() {
            break;
        }
        context.request_repaint();
    }
}

fn handle(client: Option<&mut SecureClient>, action: Action) -> anyhow::Result<Effect> {
    let client = client.ok_or_else(|| anyhow::anyhow!("Sign in first"))?;
    let mut effect = Effect::default();
    match action {
        Action::Verify(contact, code) => {
            client.verify_contact(&contact, &code)?;
            effect.notice = Some("Contact verified".into());
        }
        Action::Create(accounts) => effect.select = Some(client.start(accounts)?),
        Action::Accept(id) => {
            client.accept(id)?;
            effect.select = Some(id);
        }
        Action::Send(id, text) => {
            client.queue_text(id, &text)?;
            effect.sent = Some(id);
        }
        Action::Attach(id, path) => {
            client.queue_file(id, &path)?;
        }
        Action::Save(room, message, path) => {
            client.save_file(room, message, &path)?;
            effect.notice = Some("Verified attachment saved".into());
        }
        Action::BeginPairing => client.begin_pairing()?,
        Action::EnterPairingCode(code, name) => client.submit_pairing_code(&code, &name)?,
        Action::ConfirmPairing(challenge) => client.confirm_pairing(challenge)?,
        Action::CancelPairing => client.cancel_pairing()?,
        Action::Sync => {
            let errors = client.sync()?;
            if !errors.is_empty() {
                effect.notice = Some(errors.join("\n"));
            }
        }
        Action::Login(..) | Action::Logout => {
            unreachable!("Session changes are handled by the worker")
        }
    }
    Ok(effect)
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        while let Ok(update) = self.updates.try_recv() {
            self.view = update.view;
            self.notice = update.effect.notice;
            self.busy = false;
            self.last_sync = Instant::now();
            if let Some(id) = update.effect.select {
                self.active = Some(id);
            }
            if let Some(id) = update.effect.sent {
                self.drafts.remove(&id);
            }
            if self.view.is_none() {
                self.active = None;
                self.selected_contacts.clear();
                self.drafts.clear();
                self.pairing_code = Zeroizing::new(String::new());
                self.device_name.clear();
            }
        }
        ui.ctx().request_repaint_after(Duration::from_secs(2));
        if self.view.is_some() && self.last_sync.elapsed() >= Duration::from_secs(2) && !self.busy {
            self.last_sync = Instant::now();
            self.submit(Action::Sync);
        }
        let action = match self.view.as_ref() {
            Some(view)
                if matches!(view.pairing, PairingView::Managing { .. })
                    || !view.conversations.is_empty() =>
            {
                self.chat(ui)
            }
            Some(_) => self.additional_device(ui),
            None => self.login(ui),
        };
        if let Some(action) = action {
            self.submit(action);
        }
    }
}

impl App {
    fn submit(&mut self, action: Action) {
        if self.sender.send(action).is_ok() {
            self.busy = true;
        } else {
            self.notice = Some("The secure-chat worker stopped".into());
        }
    }

    fn login(&mut self, ui: &mut egui::Ui) -> Option<Action> {
        ui.add_space(28.0);
        ui.heading("Diffract Secure Chat");
        ui.label("Sign in with your Diffract account");
        ui.add_space(20.0);
        let mut sign_in = false;
        ui.add_enabled_ui(!self.busy, |ui| {
            egui::Grid::new("sign-in")
                .num_columns(2)
                .spacing([16.0, 10.0])
                .show(ui, |ui| {
                    ui.label("Server");
                    ui.add(egui::TextEdit::singleline(&mut self.server).desired_width(320.0));
                    ui.end_row();
                    ui.label("Username or email");
                    ui.add(egui::TextEdit::singleline(&mut self.username).desired_width(320.0));
                    ui.end_row();
                    ui.label("Password");
                    ui.add(
                        egui::TextEdit::singleline(&mut self.password)
                            .password(true)
                            .desired_width(320.0),
                    );
                    ui.end_row();
                });
            ui.add_space(10.0);
            ui.checkbox(&mut self.as_additional, "Sign in as an additional device");
            sign_in = ui
                .add_enabled(
                    !self.username.is_empty() && !self.password.is_empty(),
                    egui::Button::new("Sign in"),
                )
                .clicked();
        });
        self.status(ui);
        sign_in.then(|| {
            Action::Login(
                self.server.clone(),
                self.username.clone(),
                Zeroizing::new(std::mem::take(&mut self.password)),
                self.as_additional,
            )
        })
    }

    fn additional_device(&mut self, ui: &mut egui::Ui) -> Option<Action> {
        let view = self.view.as_ref()?;
        let PairingView::Additional {
            fingerprint,
            awaiting_approval,
            linked,
        } = &view.pairing
        else {
            return None;
        };
        let mut action = None;
        ui.horizontal(|ui| {
            ui.heading("Additional device");
            ui.label(&view.username);
            if ui
                .add_enabled(!self.busy, egui::Button::new("Sign out"))
                .clicked()
            {
                action = Some(Action::Logout);
            }
        });
        ui.add_space(12.0);
        ui.label("This device’s fingerprint");
        ui.monospace(fingerprint);
        if let Some(name) = linked {
            ui.label(format!("Linked as {name}"));
            ui.label("Keep the managing device online to sync your conversations here.");
        } else if *awaiting_approval {
            ui.label(
                "Compare this fingerprint on the managing device and approve the request there.",
            );
            if ui
                .add_enabled(!self.busy, egui::Button::new("Cancel request"))
                .clicked()
            {
                action = Some(Action::CancelPairing);
            }
        } else {
            ui.label("Open Devices on your managing device and transfer its pairing code here.");
            ui.add(
                egui::TextEdit::singleline(&mut self.device_name)
                    .hint_text("Device name")
                    .char_limit(64),
            );
            ui.add(
                egui::TextEdit::singleline(&mut *self.pairing_code)
                    .hint_text("Pairing code")
                    .password(true)
                    .char_limit(2100),
            );
            if ui
                .add_enabled(
                    !self.busy && !self.device_name.is_empty() && !self.pairing_code.is_empty(),
                    egui::Button::new("Request approval"),
                )
                .clicked()
            {
                action = Some(Action::EnterPairingCode(
                    std::mem::take(&mut self.pairing_code),
                    self.device_name.clone(),
                ));
            }
        }
        self.status(ui);
        action
    }

    fn chat(&mut self, ui: &mut egui::Ui) -> Option<Action> {
        let view = self.view.as_ref()?;
        let managing = matches!(view.pairing, PairingView::Managing { .. });
        let mut action = None;
        egui::Panel::top("secure-header").show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.heading("Diffract Secure Chat");
                ui.separator();
                ui.label(&view.username);
                if ui
                    .add_enabled(!self.busy, egui::Button::new("Sign out"))
                    .clicked()
                {
                    action = Some(Action::Logout);
                }
                if self.busy {
                    ui.spinner();
                }
            });
            if let Some(notice) = &self.notice {
                ui.label(notice);
            }
        });
        egui::Panel::left("secure-sidebar")
            .default_size(300.0)
            .show(ui, |ui| {
                egui::ScrollArea::vertical().show(ui, |ui| {
                    if managing {
                        egui::CollapsingHeader::new("Devices").show(ui, |ui| {
                            if let Some(pair_action) = manage_devices(ui, &view.pairing, self.busy)
                            {
                                action = Some(pair_action);
                            }
                        });
                        ui.separator();
                    }
                    ui.heading("Verify a contact");
                    ui.label("Compare codes over a trusted channel before sending.");
                    if ui.button("Copy my safety code").clicked() {
                        ui.ctx().copy_text(view.code.clone());
                    }
                    ui.add(
                        egui::TextEdit::singleline(&mut self.contact).hint_text("Contact username"),
                    );
                    ui.add(
                        egui::TextEdit::singleline(&mut self.code).hint_text("Contact safety code"),
                    );
                    if ui
                        .add_enabled(
                            !self.busy && !self.contact.is_empty() && !self.code.is_empty(),
                            egui::Button::new("Verify"),
                        )
                        .clicked()
                    {
                        action = Some(Action::Verify(
                            self.contact.trim().into(),
                            self.code.trim().into(),
                        ));
                    }
                    if managing {
                        ui.separator();
                        ui.heading("Start a conversation");
                        for (id, name) in &view.contacts {
                            let mut selected = self.selected_contacts.contains(id);
                            if ui.checkbox(&mut selected, name).changed() {
                                if selected {
                                    self.selected_contacts.insert(*id);
                                } else {
                                    self.selected_contacts.remove(id);
                                }
                            }
                        }
                        if ui
                            .add_enabled(
                                !self.busy && !self.selected_contacts.is_empty(),
                                egui::Button::new("Start secure chat"),
                            )
                            .clicked()
                        {
                            action = Some(Action::Create(
                                self.selected_contacts.iter().copied().collect(),
                            ));
                        }
                        if view.pending_conversations > 0 {
                            ui.label(format!(
                                "{} waiting for delivery",
                                view.pending_conversations
                            ));
                        }
                        if !view.invitations.is_empty() {
                            ui.separator();
                            ui.heading("Invitations");
                            for invite in &view.invitations {
                                ui.label(&invite.name);
                                if ui
                                    .add_enabled(
                                        !self.busy && invite.verified,
                                        egui::Button::new("Accept"),
                                    )
                                    .clicked()
                                {
                                    action = Some(Action::Accept(invite.id));
                                }
                                if !invite.verified {
                                    ui.label("Verify every participant to open this conversation.");
                                }
                            }
                        }
                    }
                    ui.separator();
                    ui.heading("Conversations");
                    for room in &view.conversations {
                        if ui
                            .selectable_label(Some(room.id) == self.active, &room.name)
                            .clicked()
                        {
                            self.active = Some(room.id);
                        }
                    }
                });
            });
        if let Some(room) = view
            .conversations
            .iter()
            .find(|room| self.active == Some(room.id))
        {
            egui::Panel::bottom("secure-composer").show(ui, |ui| {
                let draft = self.drafts.entry(room.id).or_default();
                ui.add_enabled(
                    !self.busy && !room.blocked,
                    egui::TextEdit::multiline(draft)
                        .desired_rows(3)
                        .desired_width(f32::INFINITY)
                        .hint_text("Write an encrypted message"),
                );
                if ui
                    .add_enabled(
                        !self.busy && !room.blocked && !draft.trim().is_empty(),
                        egui::Button::new("Send"),
                    )
                    .clicked()
                {
                    action = Some(Action::Send(room.id, draft.clone()));
                }
                if ui
                    .add_enabled(
                        !self.busy && !room.blocked,
                        egui::Button::new("Attach file"),
                    )
                    .clicked()
                {
                    if let Some(path) = rfd::FileDialog::new().pick_file() {
                        action = Some(Action::Attach(room.id, path));
                    }
                }
            });
            ui.heading(&room.name);
            if !managing {
                ui.weak("This device shows messages sent after it joined.");
            }
            if room.blocked {
                ui.label("Delivery paused after an inconsistent MLS journal.");
            }
            ui.separator();
            egui::ScrollArea::vertical()
                .stick_to_bottom(true)
                .show(ui, |ui| {
                    for message in room.history.iter().chain(&room.queued) {
                        let queued = room.queued.iter().any(|entry| entry.id == message.id);
                        let author = if message.sender == view.account {
                            "You"
                        } else {
                            view.contacts
                                .iter()
                                .find(|(id, _)| *id == message.sender)
                                .map_or("Verified participant", |(_, name)| name.as_str())
                        };
                        ui.label(egui::RichText::new(author).strong());
                        ui.label(&message.text);
                        if let Some(name) = message.file_name() {
                            if !queued
                                && ui
                                    .add_enabled(!self.busy, egui::Button::new("Save file"))
                                    .clicked()
                            {
                                if let Some(path) =
                                    rfd::FileDialog::new().set_file_name(name).save_file()
                                {
                                    action = Some(Action::Save(room.id, message.id, path));
                                }
                            }
                        }
                        if queued {
                            ui.weak("Queued for delivery");
                        }
                        ui.add_space(8.0);
                    }
                });
        } else {
            ui.heading("Select a secure conversation");
        }
        action
    }

    fn status(&self, ui: &mut egui::Ui) {
        if self.busy {
            ui.spinner();
        }
        if let Some(notice) = &self.notice {
            ui.label(notice);
        }
    }
}

fn manage_devices(ui: &mut egui::Ui, state: &PairingView, busy: bool) -> Option<Action> {
    let PairingView::Managing {
        code,
        request,
        linked,
        delivering_approval,
    } = state
    else {
        return None;
    };
    if let Some(name) = linked {
        ui.label(format!("Authorized device: {name}"));
    }
    if *delivering_approval {
        ui.label("Waiting for the server to deliver the signed approval.");
    } else if let Some(request) = request {
        ui.label(&request.name);
        ui.monospace(&request.fingerprint);
        ui.label("Compare this fingerprint on your other device before approving.");
        if ui
            .add_enabled(!busy, egui::Button::new("Approve device"))
            .clicked()
        {
            return Some(Action::ConfirmPairing(request.challenge));
        }
    } else if let Some(code) = code {
        ui.label("Transfer this code directly to your other device. It expires in 10 minutes.");
        show_pairing_qr(ui, code);
        if ui.button("Copy pairing code").clicked() {
            ui.ctx().copy_text(code.to_string());
        }
    } else {
        let label = if linked.is_some() {
            "Retry linking this device"
        } else {
            "Link a device"
        };
        if ui.add_enabled(!busy, egui::Button::new(label)).clicked() {
            return Some(Action::BeginPairing);
        }
    }
    if code.is_some()
        && ui
            .add_enabled(!busy, egui::Button::new("Cancel pairing"))
            .clicked()
    {
        return Some(Action::CancelPairing);
    }
    None
}

fn show_pairing_qr(ui: &mut egui::Ui, text: &str) {
    let Ok(code) = qrcode::QrCode::new(text) else {
        return;
    };
    let width = code.width();
    let total = (width + 8) as f32;
    let scale = (ui.available_width().min(224.0) / total).floor().max(1.0);
    let (response, painter) =
        ui.allocate_painter(egui::Vec2::splat(total * scale), egui::Sense::hover());
    painter.rect_filled(response.rect, 0.0, egui::Color32::WHITE);
    let black_cells = code
        .into_colors()
        .into_iter()
        .enumerate()
        .filter(|(_, color)| *color == qrcode::Color::Dark)
        .map(|(index, _)| {
            let offset = egui::vec2(
                ((index % width) + 4) as f32 * scale,
                ((index / width) + 4) as f32 * scale,
            );
            egui::Shape::rect_filled(
                egui::Rect::from_min_size(response.rect.min + offset, egui::Vec2::splat(scale)),
                0.0,
                egui::Color32::BLACK,
            )
        });
    painter.extend(black_cells);
}
