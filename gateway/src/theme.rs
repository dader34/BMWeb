//! The window's look: light blue colours, BMWeb's typeface, and the few
//! widgets drawn its way.

use std::sync::Arc;

use eframe::egui::{
    self, Color32, CornerRadius, FontData, FontDefinitions, FontFamily, FontId, RichText, Sense,
    Stroke, TextStyle,
};

pub const BG: Color32 = Color32::from_rgb(0xd7, 0xe9, 0xf7);
pub const PANEL: Color32 = Color32::from_rgb(0xf3, 0xf9, 0xfd);
pub const RAISED: Color32 = Color32::from_rgb(0xec, 0xf5, 0xfc);
pub const LINE: Color32 = Color32::from_rgb(0xb3, 0xce, 0xe2);
pub const LINE_BRIGHT: Color32 = Color32::from_rgb(0x94, 0xb6, 0xcf);
pub const INK: Color32 = Color32::from_rgb(0x10, 0x22, 0x2f);
pub const INK_DIM: Color32 = Color32::from_rgb(0x47, 0x60, 0x73);
pub const INK_FAINT: Color32 = Color32::from_rgb(0x7a, 0x92, 0xa5);
/// Marks what is chosen or set.
pub const ACCENT: Color32 = Color32::from_rgb(0x0b, 0x84, 0xd1);
/// Caution.
pub const AMBER: Color32 = Color32::from_rgb(0xb8, 0x6a, 0x00);
pub const GREEN: Color32 = Color32::from_rgb(0x1a, 0x9a, 0x58);
pub const RED: Color32 = Color32::from_rgb(0xd0, 0x30, 0x2f);
/// The state of something not connected.
pub const OFF: Color32 = INK_FAINT;

/// Space between the window's edge and its content.
pub const MARGIN: i8 = 16;
/// Room left for the window buttons drawn over the content.
pub const TITLE_BAR: i8 = if cfg!(target_os = "macos") {
    30
} else {
    MARGIN
};

const RADIUS: u8 = 6;

/// The heavier weight, for names and headings.
pub fn bold() -> FontFamily {
    FontFamily::Name("bold".into())
}

/// Text in the heavier weight.
pub fn name(text: &str) -> RichText {
    RichText::new(text).family(bold()).color(INK)
}

/// Sets the fonts and colours for the whole window.
pub fn apply(ctx: &egui::Context) {
    let mut fonts = FontDefinitions::default();
    for (key, bytes) in [
        (
            "archivo",
            &include_bytes!("../assets/Archivo-Medium.ttf")[..],
        ),
        (
            "archivo-bold",
            &include_bytes!("../assets/Archivo-Bold.ttf")[..],
        ),
    ] {
        fonts
            .font_data
            .insert(key.into(), Arc::new(FontData::from_static(bytes)));
    }
    // the toolkit's own fonts stay behind ours for the glyphs ours lack
    let mut body = fonts.families[&FontFamily::Proportional].clone();
    let mut heavy = body.clone();
    body.insert(0, "archivo".into());
    heavy.insert(0, "archivo-bold".into());
    fonts.families.insert(FontFamily::Proportional, body);
    fonts.families.insert(bold(), heavy);
    ctx.set_fonts(fonts);

    ctx.set_theme(egui::Theme::Light);
    ctx.all_styles_mut(|style| {
        style.text_styles = [
            (TextStyle::Heading, FontId::new(19.0, bold())),
            (TextStyle::Body, FontId::proportional(14.0)),
            (TextStyle::Button, FontId::proportional(14.0)),
            (TextStyle::Small, FontId::proportional(12.0)),
            (TextStyle::Monospace, FontId::monospace(12.0)),
        ]
        .into();
        style.spacing.item_spacing = egui::vec2(8.0, 8.0);
        style.spacing.button_padding = egui::vec2(10.0, 5.0);
        style.spacing.interact_size.y = 28.0;

        let v = &mut style.visuals;
        v.panel_fill = BG;
        v.window_fill = RAISED;
        v.window_stroke = Stroke::new(1.0, LINE_BRIGHT);
        v.extreme_bg_color = PANEL;
        v.weak_text_color = Some(INK_DIM);
        v.hyperlink_color = ACCENT;
        v.warn_fg_color = AMBER;
        v.error_fg_color = RED;
        v.selection.bg_fill = ACCENT.gamma_multiply(0.3);
        v.selection.stroke = Stroke::new(1.0, ACCENT);
        let radius = CornerRadius::same(RADIUS);
        v.window_corner_radius = radius;
        v.menu_corner_radius = radius;
        let w = &mut v.widgets;
        for state in [
            &mut w.noninteractive,
            &mut w.inactive,
            &mut w.hovered,
            &mut w.active,
            &mut w.open,
        ] {
            state.corner_radius = radius;
            state.weak_bg_fill = RAISED;
            state.bg_fill = RAISED;
            state.bg_stroke = Stroke::new(1.0, LINE);
            state.fg_stroke = Stroke::new(1.0, INK);
            state.expansion = 0.0;
        }
        w.noninteractive.bg_fill = PANEL;
        w.inactive.bg_stroke.color = LINE_BRIGHT;
        w.hovered.bg_stroke.color = INK_FAINT;
        w.active.bg_stroke.color = ACCENT;
    });
}

/// A group of related lines.
pub fn card(ui: &mut egui::Ui, inside: impl FnOnce(&mut egui::Ui)) {
    ui.add_space(2.0);
    ui.scope(inside);
    ui.add_space(2.0);
}

/// A thin line across the window, between rows and groups.
pub fn rule(ui: &mut egui::Ui) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 1.0), Sense::hover());
    ui.painter()
        .hline(rect.x_range(), rect.center().y, Stroke::new(1.0, LINE));
}

/// A state mark: a tick in the accent colour for [`GREEN`], the icon's grey
/// dash badge for [`OFF`], a dot of the colour for anything else.
pub fn mark(ui: &mut egui::Ui, colour: Color32) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(18.0, 18.0), Sense::hover());
    let painter = ui.painter();
    let centre = rect.center();
    if colour == OFF {
        // the icon's not connected badge: a grey disc with a white dash
        painter.circle_filled(centre, 8.5, Color32::from_rgb(52, 44, 30));
        painter.circle_filled(centre, 7.3, Color32::from_rgb(130, 130, 130));
        painter.line_segment(
            [centre - egui::vec2(3.8, 0.0), centre + egui::vec2(3.8, 0.0)],
            Stroke::new(2.2, Color32::WHITE),
        );
    } else if colour == GREEN {
        let tick = [
            centre + egui::vec2(-5.5, 0.5),
            centre + egui::vec2(-1.5, 4.5),
            centre + egui::vec2(5.5, -4.0),
        ];
        painter.add(egui::Shape::line(tick.to_vec(), Stroke::new(2.2, ACCENT)));
    } else {
        painter.circle_filled(centre, 6.0, colour);
    }
    response
}

/// A thin bar filled to `part` (0 to 1).
pub fn progress(ui: &mut egui::Ui, part: f32) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 6.0), Sense::hover());
    let painter = ui.painter();
    painter.rect_filled(rect, 3.0, LINE);
    let mut filled = rect;
    filled.set_width(rect.width() * part.clamp(0.0, 1.0));
    painter.rect_filled(filled, 3.0, ACCENT);
}

/// A row of page names; the chosen one is underlined.
pub fn tabs<T: Copy + PartialEq>(ui: &mut egui::Ui, chosen: &mut T, pages: &[(T, &str)]) {
    let mut marked = None;
    let row = ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 18.0;
        for (page, text) in pages {
            let on = *chosen == *page;
            let label = egui::Label::new(name(text).color(if on { INK } else { INK_DIM }))
                .selectable(false)
                .sense(Sense::click());
            let shown = ui
                .add(label)
                .on_hover_cursor(egui::CursorIcon::PointingHand);
            if shown.clicked() {
                *chosen = *page;
            }
            if on {
                marked = Some(shown.rect.x_range());
            }
        }
    });
    let y = row.response.rect.bottom() + 6.0;
    let painter = ui.painter();
    painter.hline(ui.max_rect().x_range(), y, Stroke::new(1.0, LINE));
    if let Some(under) = marked {
        painter.hline(under, y - 0.5, Stroke::new(2.0, ACCENT));
    }
    ui.add_space(6.0);
}

/// A tick box that fills with the accent colour when set.
pub fn check(ui: &mut egui::Ui, set: &mut bool, text: &str) -> egui::Response {
    let side = 16.0;
    let gap = 8.0;
    let words =
        ui.painter()
            .layout_no_wrap(text.to_owned(), TextStyle::Body.resolve(ui.style()), INK);
    let size = egui::vec2(side + gap + words.size().x, side.max(words.size().y));
    let (rect, mut response) = ui.allocate_exact_size(size, Sense::click());
    if response.clicked() {
        *set = !*set;
        response.mark_changed();
    }
    response
        .widget_info(|| egui::WidgetInfo::selected(egui::WidgetType::Checkbox, true, *set, text));
    let painter = ui.painter();
    let centre = egui::pos2(rect.left() + side / 2.0, rect.center().y);
    let mark = egui::Rect::from_center_size(centre, egui::vec2(side, side));
    let edge = match (*set, response.hovered() || response.has_focus()) {
        (true, _) => ACCENT,
        (false, true) => INK_DIM,
        (false, false) => INK_FAINT,
    };
    painter.rect(
        mark,
        4.0,
        if *set { ACCENT } else { PANEL },
        Stroke::new(1.5, edge),
        egui::StrokeKind::Inside,
    );
    if *set {
        let tick = [
            mark.left_top() + egui::vec2(4.0, 8.2),
            mark.left_top() + egui::vec2(7.0, 11.0),
            mark.left_top() + egui::vec2(12.0, 5.0),
        ];
        painter.add(egui::Shape::line(tick.to_vec(), Stroke::new(2.0, PANEL)));
    }
    painter.galley(
        egui::pos2(mark.right() + gap, rect.center().y - words.size().y / 2.0),
        words,
        INK,
    );
    response
}
