#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::mpsc::{self, Receiver, Sender},
    time::{Duration, Instant},
};

use diffract_secure_client::{SecureClient, View};
use eframe::egui;
use uuid::Uuid;
use zeroize::Zeroizing;

enum Action {
    Login(String, String, Zeroizing<String>),
    Logout,
    Verify(String, String),
    Create(Vec<Uuid>),
    Accept(Uuid),
    Send(Uuid, String),
    Attach(Uuid, PathBuf),
    Save(Uuid, Uuid, PathBuf),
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
            Action::Login(server, username, password) => {
                SecureClient::connect(&server, &username, &password).map(|connected| {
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
            }
        }
        ui.ctx().request_repaint_after(Duration::from_secs(2));
        if self.view.is_some() && self.last_sync.elapsed() >= Duration::from_secs(2) && !self.busy {
            self.last_sync = Instant::now();
            self.submit(Action::Sync);
        }
        let action = if self.view.is_some() {
            self.chat(ui)
        } else {
            self.login(ui)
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
            )
        })
    }

    fn chat(&mut self, ui: &mut egui::Ui) -> Option<Action> {
        let view = self.view.as_ref()?;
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
