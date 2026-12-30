//! Generate report (Analyze › Generate report): the part list as one PDF or HTML file that needs nothing else, its
//! pictures and, for the PDF, its font inside. Written here, so no printer and no network is involved.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use serde::Deserialize;
use ttf_parser::{Face, GlyphId};

use crate::label::font::BUNDLED;

/// `Report` in src/report/ipc.ts. Pictures are JPEG files in base64.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub title: String,
    /// What the texts are written in, for the page's lang: "en", "sr-Latn".
    pub language: String,
    /// The heads of WIDTHS.
    pub columns: [String; 5],
    /// "{done} of {all}", at the foot of a PDF page.
    pub page: String,
    /// Lines under the title.
    pub lines: Vec<String>,
    pub picture: Option<String>,
    pub rows: Vec<Row>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Row {
    pub picture: Option<String>,
    pub name: String,
    pub group: String,
    /// One per entry of `columns` after the name.
    pub cells: [String; 4],
}

/// How wide the table's columns after the picture are on paper (pt): name, size, volume, triangles, mesh.
const WIDTHS: [f64; 5] = [170.0, 125.0, 62.0, 58.0, 40.0];

const DAMAGED: &str = "A picture for the report is damaged.";

fn base64(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut bits, mut held) = (0u32, 0);
    for c in text.trim_end_matches('=').bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(DAMAGED.into()),
        };
        bits = bits << 6 | u32::from(v);
        held += 6;
        if held >= 8 {
            held -= 8;
            out.push((bits >> held) as u8);
        }
    }
    Ok(out)
}

/// A PNG file sent as base64 (Save screenshot).
pub fn png(text: &str) -> Result<Vec<u8>, String> {
    let bytes = base64(text)?;
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok(bytes)
    } else {
        Err(DAMAGED.into())
    }
}

/// A JPEG's width and height, from its frame header.
fn jpeg_size(b: &[u8]) -> Option<(u32, u32)> {
    if !b.starts_with(&[0xff, 0xd8]) {
        return None;
    }
    let mut at = 2;
    while at + 9 < b.len() && b[at] == 0xff {
        let pair = |i: usize| u32::from(b[i]) << 8 | u32::from(b[i + 1]);
        if matches!(b[at + 1], 0xc0..=0xc2) {
            let (h, w) = (pair(at + 5), pair(at + 7));
            return (w > 0 && h > 0 && b[at + 9] == 3).then_some((w, h));
        }
        at += 2 + pair(at + 2) as usize;
    }
    None
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn html(r: &Report) -> Result<String, String> {
    let image = |data: &Option<String>, class: &str| -> Result<String, String> {
        let Some(data) = data else {
            return Ok(String::new());
        };
        let (w, h) = jpeg_size(&base64(data)?).ok_or(DAMAGED)?;
        Ok(format!(
            "<img class=\"{class}\" width=\"{w}\" height=\"{h}\" alt=\"\" src=\"data:image/jpeg;base64,{data}\">"
        ))
    };
    let title = escaped(&r.title);
    let mut out = format!(
        "<!doctype html>\n<html lang=\"{}\">\n<meta charset=\"utf-8\">\n<title>{title}</title>\n<style>\n\
body{{font:14px system-ui,sans-serif;color:#1b2028;background:#fff;max-width:960px;margin:32px auto;padding:0 16px}}\n\
h1{{font-size:24px;margin:0 0 8px}}p{{margin:2px 0;color:#5d6877}}\n\
.all{{display:block;max-width:100%;height:auto;margin:16px 0}}.one{{display:block;width:80px;height:80px}}\n\
table{{border-collapse:collapse;width:100%;margin-top:16px}}thead{{display:table-header-group}}tr{{break-inside:avoid}}\n\
th{{text-align:left;color:#5d6877;font-weight:600}}th,td{{padding:6px 8px;border-bottom:1px solid #d3d8df;vertical-align:middle}}\n\
td{{overflow-wrap:anywhere}}.n{{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}}small{{display:block;color:#5d6877}}\n\
</style>\n<h1>{title}</h1>\n",
        escaped(&r.language)
    );
    for line in &r.lines {
        let _ = writeln!(out, "<p>{}</p>", escaped(line));
    }
    out += &image(&r.picture, "all")?;
    let pictures = r.rows.iter().any(|row| row.picture.is_some());
    out += "\n<table>\n<thead><tr>";
    if pictures {
        out += "<th></th>";
    }
    for (i, name) in r.columns.iter().enumerate() {
        let class = if right(i) { " class=\"n\"" } else { "" };
        let _ = write!(out, "<th{class}>{}</th>", escaped(name));
    }
    out += "</tr></thead>\n<tbody>\n";
    for row in &r.rows {
        out += "<tr>";
        if pictures {
            let _ = write!(out, "<td>{}</td>", image(&row.picture, "one")?);
        }
        let _ = write!(out, "<td>{}", escaped(&row.name));
        if !row.group.is_empty() {
            let _ = write!(out, "<small>{}</small>", escaped(&row.group));
        }
        out += "</td>";
        for (i, cell) in row.cells.iter().enumerate() {
            let class = if right(i + 1) { " class=\"n\"" } else { "" };
            let _ = write!(out, "<td{class}>{}</td>", escaped(cell));
        }
        out += "</tr>\n";
    }
    out += "</tbody>\n</table>\n</html>\n";
    Ok(out)
}

/// Whether a column holds numbers, which line up on the right.
fn right(column: usize) -> bool {
    matches!(column, 2 | 3)
}

const PAGE: (f64, f64) = (595.28, 841.89);
const MARGIN: f64 = 40.0;
const PICTURE: f64 = 54.0;
/// Between two columns.
const GAP: f64 = 8.0;

/// The font on paper: text becomes glyph numbers, and the ones used are remembered for the font's tables.
struct Pen {
    face: Face<'static>,
    used: BTreeMap<u16, char>,
}

impl Pen {
    fn glyph(&self, c: char) -> GlyphId {
        let known = |c| self.face.glyph_index(c).filter(|g| g.0 != 0);
        known(c).or_else(|| known('?')).unwrap_or(GlyphId(0))
    }

    /// A glyph's width in thousandths of the font size.
    fn advance(&self, g: GlyphId) -> f64 {
        f64::from(self.face.glyph_hor_advance(g).unwrap_or(0)) * 1000.0
            / f64::from(self.face.units_per_em())
    }

    fn width(&self, text: &str, size: f64) -> f64 {
        text.chars()
            .map(|c| self.advance(self.glyph(c)))
            .sum::<f64>()
            * size
            / 1000.0
    }

    /// `text`, or as much of it as fits before an ellipsis.
    fn fitted(&self, text: &str, size: f64, room: f64) -> String {
        if self.width(text, size) <= room {
            return text.into();
        }
        let mut kept: String = text.into();
        while kept.pop().is_some() {
            let short = format!("{}…", kept.trim_end());
            if self.width(&short, size) <= room {
                return short;
            }
        }
        String::new()
    }

    /// `text` on at most `lines` lines, broken anywhere, since part names often have no spaces.
    fn wrapped(&self, text: &str, size: f64, room: f64, lines: usize) -> Vec<String> {
        let mut out = Vec::new();
        let mut rest = text;
        while out.len() + 1 < lines && self.width(rest, size) > room {
            let mut end = 0;
            let mut nice = 0;
            for (i, c) in rest.char_indices() {
                let next = i + c.len_utf8();
                if self.width(&rest[..next], size) > room {
                    break;
                }
                end = next;
                if matches!(c, ' ' | '_' | '-' | '.') {
                    nice = next;
                }
            }
            let cut = if nice > 0 { nice } else { end };
            if cut == 0 {
                break;
            }
            out.push(rest[..cut].trim_end().to_string());
            rest = rest[cut..].trim_start();
        }
        out.push(self.fitted(rest, size, room));
        out
    }

    /// Writes one line with its baseline at (x, y) in a grey (0 black).
    fn text(&mut self, page: &mut String, x: f64, y: f64, size: f64, grey: f64, text: &str) {
        let mut hex = String::new();
        for c in text.chars() {
            let g = self.glyph(c);
            self.used.entry(g.0).or_insert(c);
            let _ = write!(hex, "{:04X}", g.0);
        }
        let _ = writeln!(
            page,
            "BT {grey} g /F {size} Tf {x:.2} {y:.2} Td <{hex}> Tj ET"
        );
    }
}

/// The numbered objects of a PDF file.
struct Objects(Vec<Vec<u8>>);

impl Objects {
    fn add(&mut self, body: impl Into<Vec<u8>>) -> usize {
        self.0.push(body.into());
        self.0.len()
    }

    fn stream(&mut self, dict: &str, data: &[u8]) -> usize {
        let mut body = format!("<< {dict} /Length {} >>\nstream\n", data.len()).into_bytes();
        body.extend_from_slice(data);
        body.extend_from_slice(b"\nendstream");
        self.add(body)
    }

    fn file(self, root: usize) -> Vec<u8> {
        let mut out = b"%PDF-1.5\n%\xe2\xe3\xcf\xd3\n".to_vec();
        let mut starts = Vec::new();
        for (i, body) in self.0.iter().enumerate() {
            starts.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
            out.extend_from_slice(body);
            out.extend_from_slice(b"\nendobj\n");
        }
        let table = out.len();
        let mut tail = format!("xref\n0 {}\n0000000000 65535 f \n", starts.len() + 1);
        for start in &starts {
            let _ = writeln!(tail, "{start:010} 00000 n ");
        }
        let _ = write!(
            tail,
            "trailer\n<< /Size {} /Root {root} 0 R >>\nstartxref\n{table}\n%%EOF\n",
            starts.len() + 1
        );
        out.extend_from_slice(tail.as_bytes());
        out
    }
}

/// A page being filled: its drawing, the pictures on it, and how far down it is used.
struct Sheet {
    marks: String,
    pictures: Vec<usize>,
    y: f64,
}

pub fn pdf(r: &Report) -> Result<Vec<u8>, String> {
    let face = Face::parse(BUNDLED, 0).map_err(|_| "The font could not be read.".to_string())?;
    let mut pen = Pen {
        face,
        used: BTreeMap::new(),
    };
    let mut objects = Objects(Vec::new());
    let mut place = |data: &Option<String>| -> Result<Option<(usize, f64, f64)>, String> {
        let Some(data) = data else { return Ok(None) };
        let bytes = base64(data)?;
        let (w, h) = jpeg_size(&bytes).ok_or(DAMAGED)?;
        let dict = format!(
            "/Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode"
        );
        Ok(Some((
            objects.stream(&dict, &bytes),
            f64::from(w),
            f64::from(h),
        )))
    };
    let draw = |sheet: &mut Sheet, id: usize, [x, y, w, h]: [f64; 4]| {
        let _ = writeln!(
            sheet.marks,
            "q {w:.2} 0 0 {h:.2} {x:.2} {y:.2} cm /I{id} Do Q"
        );
        sheet.pictures.push(id);
    };
    let fresh = || Sheet {
        marks: String::new(),
        pictures: Vec::new(),
        y: PAGE.1 - MARGIN,
    };
    let room = PAGE.0 - 2.0 * MARGIN;
    let mut sheets: Vec<Sheet> = Vec::new();
    let mut sheet = fresh();
    for line in pen.wrapped(&r.title, 18.0, room, 2) {
        sheet.y -= 20.0;
        let y = sheet.y;
        pen.text(&mut sheet.marks, MARGIN, y, 18.0, 0.1, &line);
    }
    sheet.y -= 4.0;
    let lines: Vec<String> = r
        .lines
        .iter()
        .flat_map(|l| pen.wrapped(l, 9.5, room, 3))
        .collect();
    for line in lines {
        sheet.y -= 13.0;
        pen.text(&mut sheet.marks, MARGIN, sheet.y, 9.5, 0.35, &line);
    }
    if let Some((id, w, h)) = place(&r.picture)? {
        let scale = (room / w).min(260.0 / h);
        sheet.y -= h * scale + 10.0;
        let at = [MARGIN, sheet.y, w * scale, h * scale];
        draw(&mut sheet, id, at);
    }
    let pictures = r.rows.iter().any(|row| row.picture.is_some());
    let left = MARGIN + if pictures { PICTURE + GAP } else { 0.0 };
    // Without pictures the names get their room.
    let mut widths = WIDTHS;
    if !pictures {
        widths[0] += PICTURE + GAP;
    }
    // A longer word for the mesh, in another language, takes its room from the names.
    let states = r.rows.iter().map(|row| pen.width(&row.cells[3], 9.0));
    let state = states.fold(pen.width(&r.columns[4], 8.0), f64::max);
    let more = (state - widths[4]).clamp(0.0, 60.0);
    widths[0] -= more;
    widths[4] += more;
    let row_height = if pictures { PICTURE + 6.0 } else { 27.0 };
    let line = |sheet: &mut Sheet, grey: f64| {
        let y = sheet.y;
        let _ = writeln!(
            sheet.marks,
            "{grey} G 0.5 w {MARGIN:.2} {y:.2} m {:.2} {y:.2} l S",
            PAGE.0 - MARGIN,
        );
    };
    let head = |sheet: &mut Sheet, pen: &mut Pen| {
        sheet.y -= 22.0;
        let mut x = left;
        for (i, name) in r.columns.iter().enumerate() {
            let shift = if right(i) {
                widths[i] - GAP - pen.width(name, 8.0)
            } else {
                0.0
            };
            pen.text(&mut sheet.marks, x + shift, sheet.y, 8.0, 0.35, name);
            x += widths[i];
        }
        sheet.y -= 6.0;
        line(sheet, 0.6);
    };
    head(&mut sheet, &mut pen);
    for row in &r.rows {
        if sheet.y - row_height < MARGIN + 14.0 {
            sheets.push(std::mem::replace(&mut sheet, fresh()));
            head(&mut sheet, &mut pen);
        }
        let middle = sheet.y - row_height / 2.0;
        sheet.y -= row_height;
        if let Some((id, w, h)) = place(&row.picture)? {
            let scale = PICTURE / w.max(h);
            let (w, h) = (w * scale, h * scale);
            draw(
                &mut sheet,
                id,
                [MARGIN + (PICTURE - w) / 2.0, middle - h / 2.0, w, h],
            );
        }
        let mut lines: Vec<(String, f64)> = pen
            .wrapped(
                &row.name,
                9.0,
                widths[0] - GAP,
                if pictures { 3 } else { 1 },
            )
            .into_iter()
            .map(|l| (l, 0.1))
            .collect();
        if !row.group.is_empty() {
            lines.push((pen.fitted(&row.group, 9.0, widths[0] - GAP), 0.45));
        }
        let top = middle + 11.0 * (lines.len() as f64 / 2.0) - 8.5;
        for (i, (text, grey)) in lines.iter().enumerate() {
            pen.text(
                &mut sheet.marks,
                left,
                top - 11.0 * i as f64,
                9.0,
                *grey,
                text,
            );
        }
        let mut x = left + widths[0];
        for (i, cell) in row.cells.iter().enumerate() {
            let room = widths[i + 1] - if i == 3 { 0.0 } else { GAP };
            let text = pen.fitted(cell, 9.0, room);
            let shift = if right(i + 1) {
                room - pen.width(&text, 9.0)
            } else {
                0.0
            };
            pen.text(&mut sheet.marks, x + shift, middle - 3.0, 9.0, 0.1, &text);
            x += widths[i + 1];
        }
        line(&mut sheet, 0.85);
    }
    sheets.push(sheet);
    let count = sheets.len();
    for (i, sheet) in sheets.iter_mut().enumerate() {
        let text = (r.page)
            .replace("{done}", &(i + 1).to_string())
            .replace("{all}", &count.to_string());
        let x = PAGE.0 - MARGIN - pen.width(&text, 8.0);
        pen.text(&mut sheet.marks, x, MARGIN - 12.0, 8.0, 0.45, &text);
    }

    let font = font(&mut objects, &pen);
    // The pages name their parent, which comes right after them.
    let parent = objects.0.len() + 2 * count + 1;
    let mut kids = String::new();
    for sheet in &sheets {
        let marks = objects.stream("", sheet.marks.as_bytes());
        let images: String = sheet
            .pictures
            .iter()
            .map(|id| format!("/I{id} {id} 0 R "))
            .collect();
        let page = objects.add(format!(
            "<< /Type /Page /Parent {parent} 0 R /MediaBox [0 0 {} {}] /Contents {marks} 0 R /Resources << /Font << /F {font} 0 R >> /XObject << {images}>> >> >>",
            PAGE.0, PAGE.1
        ));
        let _ = write!(kids, "{page} 0 R ");
    }
    objects.add(format!("<< /Type /Pages /Kids [{kids}] /Count {count} >>"));
    let root = objects.add(format!("<< /Type /Catalog /Pages {parent} 0 R >>"));
    Ok(objects.file(root))
}

/// The font with the widths of the glyphs used and which letter each is, so the text can be searched and copied.
fn font(objects: &mut Objects, pen: &Pen) -> usize {
    let face = &pen.face;
    let em = |v: i16| f64::from(v) * 1000.0 / f64::from(face.units_per_em());
    let file = objects.stream(&format!("/Length1 {}", BUNDLED.len()), BUNDLED);
    let b = face.global_bounding_box();
    let descriptor = objects.add(format!(
        "<< /Type /FontDescriptor /FontName /NotoSans-Regular /Flags 4 /FontBBox [{:.0} {:.0} {:.0} {:.0}] /ItalicAngle 0 /Ascent {:.0} /Descent {:.0} /CapHeight {:.0} /StemV 80 /FontFile2 {file} 0 R >>",
        em(b.x_min), em(b.y_min), em(b.x_max), em(b.y_max), em(face.ascender()), em(face.descender()), em(face.capital_height().unwrap_or(700)),
    ));
    let widths: String = pen
        .used
        .keys()
        .map(|&g| format!("{g} [{:.1}] ", pen.advance(GlyphId(g))))
        .collect();
    let child = objects.add(format!(
        "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /NotoSans-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {descriptor} 0 R /CIDToGIDMap /Identity /DW 600 /W [{widths}] >>"
    ));
    let mut map = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Letters def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let used: Vec<_> = pen.used.iter().collect();
    for some in used.chunks(100) {
        let _ = writeln!(map, "{} beginbfchar", some.len());
        for (g, c) in some {
            let mut units = [0u16; 2];
            let hex: String = c
                .encode_utf16(&mut units)
                .iter()
                .map(|u| format!("{u:04X}"))
                .collect();
            let _ = writeln!(map, "<{g:04X}> <{hex}>");
        }
        map += "endbfchar\n";
    }
    map += "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
    let letters = objects.stream("", map.as_bytes());
    objects.add(format!(
        "<< /Type /Font /Subtype /Type0 /BaseFont /NotoSans-Regular /Encoding /Identity-H /DescendantFonts [{child} 0 R] /ToUnicode {letters} 0 R >>"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An 8 × 8 grey JPEG with three components.
    pub const DOT: &str = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABsSFBcUERsXFhceHBsgKEIrKCUlKFE6PTBCYFVlZF9VXVtqeJmBanGQc1tdhbWGkJ6jq62rZ4C8ybqmx5moq6T/2wBDARweHigjKE4rK06kbl1upKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKT/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKQCF//Z";

    fn report(rows: usize, picture: bool) -> Report {
        let dot = picture.then(|| DOT.to_string());
        Report {
            title: "Brod <\"Čačak\"> & sons".into(),
            language: "en".into(),
            columns: ["Part", "Size (mm)", "Volume (cm³)", "Triangles", "Mesh"].map(String::from),
            page: "{done} of {all}".into(),
            lines: vec!["24 December 2026".into(), "12 parts, 34.5 cm³".into()],
            picture: dot.clone(),
            rows: (0..rows)
                .map(|i| Row {
                    picture: dot.clone(),
                    name: format!("Deck_gun_barrel_starboard_forward_version_{i:03}_Ž"),
                    group: if i % 2 == 0 {
                        "Hull".into()
                    } else {
                        String::new()
                    },
                    cells: [
                        "120.55 × 30.10 × 8.00".into(),
                        "1.234".into(),
                        "12,345".into(),
                        "OK".into(),
                    ],
                })
                .collect(),
        }
    }

    #[test]
    fn the_page_escapes_names_and_loads_nothing() {
        let page = html(&report(3, true)).unwrap();
        assert!(page.contains("Brod &lt;&quot;Čačak&quot;&gt; &amp; sons"));
        assert_eq!(page.matches("<img").count(), 4);
        assert_eq!(page.matches("src=\"data:image/jpeg;base64,").count(), 4);
        assert!(!page.contains("http"));
        let mut bad = report(1, true);
        bad.picture = Some("\"><script>".into());
        assert!(html(&bad).is_err() && pdf(&bad).is_err());
        assert!(png("iVBORw0KGgo=").is_ok() && png(DOT).is_err());
    }

    /// The window writes the PDF in English for the languages the font has no letters for (src/report/session.ts).
    #[test]
    fn the_font_has_the_letters_of_every_language_but_chinese_and_japanese() {
        let face = Face::parse(BUNDLED, 0).unwrap();
        for file in std::fs::read_dir("../src/locales").unwrap().flatten() {
            let text = std::fs::read_to_string(file.path()).unwrap();
            let drawn = (text.chars())
                .filter(|c| c.is_alphabetic())
                .all(|c| face.glyph_index(c).is_some());
            let name = file.file_name().into_string().unwrap();
            assert_eq!(drawn, !["zh.json", "ja.json"].contains(&&*name), "{name}");
        }
    }

    #[test]
    fn the_pdf_is_whole_with_every_part_on_a_page() {
        for pictures in [true, false] {
            let file = pdf(&report(60, pictures)).unwrap();
            if let Ok(dir) = std::env::var("TRICKY3D_SAMPLE") {
                std::fs::write(format!("{dir}/report-{pictures}.pdf"), &file).unwrap();
            }
            let has = |what: &str| {
                file.windows(what.len())
                    .filter(|w| *w == what.as_bytes())
                    .count()
            };
            let pages = has("/Type /Page ");
            assert!(pages >= if pictures { 5 } else { 2 }, "{pages}");
            assert_eq!(has(&format!("/Count {pages} ")), 1);
            assert_eq!(has("/Subtype /Image"), if pictures { 61 } else { 0 });
            // Every entry of the table points at its object.
            let tail = String::from_utf8_lossy(&file[file.len() - 60..]).into_owned();
            let table: usize = tail
                .split("startxref\n")
                .nth(1)
                .and_then(|t| t.lines().next())
                .and_then(|n| n.parse().ok())
                .unwrap();
            let text = String::from_utf8_lossy(&file[table..]).into_owned();
            for (i, entry) in text
                .lines()
                .skip(3)
                .take_while(|l| l.ends_with("n "))
                .enumerate()
            {
                let at: usize = entry[..10].parse().unwrap();
                assert!(file[at..].starts_with(format!("{} 0 obj", i + 1).as_bytes()));
            }
        }
    }
}
