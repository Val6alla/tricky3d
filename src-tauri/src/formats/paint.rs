//! Colours and pictures on a part: what the readers find and the writers put back. Pictures stay the bytes of their
//! file; the window draws them.

use crate::texts::Text;
use crate::{msg, text};
use std::path::{Component, Path, PathBuf};

/// `Paint::picture` of a triangle without one.
pub const NO_PICTURE: u32 = u32::MAX;

/// Pictures over a part's triangles.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Paint {
    /// u, v of each triangle's three corners, 6 numbers per triangle; v runs up, 0 to 1 over the picture.
    pub uv: Vec<f32>,
    /// Which picture each triangle has (an index into the file's), or NO_PICTURE.
    pub picture: Vec<u32>,
}

impl Paint {
    /// Triangles without a picture, `n` of them.
    pub fn none(n: usize) -> Paint {
        Paint {
            uv: vec![0.0; 6 * n],
            picture: vec![NO_PICTURE; n],
        }
    }

    pub fn push(&mut self, picture: u32, corners: [[f32; 2]; 3]) {
        self.picture.push(picture);
        self.uv.extend(corners.as_flattened());
    }

    /// Follows triangles that were turned round by swapping their last two corners.
    pub fn turned(mut self) -> Paint {
        for t in self.uv.as_chunks_mut::<6>().0 {
            t.swap(2, 4);
            t.swap(3, 5);
        }
        self
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Picture {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// A picture a reader found: named by the file, to be read from its folder, or held in the file itself.
#[derive(Clone, Debug, PartialEq)]
pub enum Found {
    Named(String),
    Held(Picture),
}

/// Most bytes one picture may have.
const MOST_BYTES: u64 = 128 << 20;

/// The kind of picture the bytes are, as its media type; None for one the window cannot draw.
pub fn kind(bytes: &[u8]) -> Option<&'static str> {
    Some(match bytes {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [0xff, 0xd8, 0xff, ..] => "image/jpeg",
        [b'B', b'M', ..] => "image/bmp",
        [b'G', b'I', b'F', b'8', ..] => "image/gif",
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => "image/webp",
        _ => return None,
    })
}

pub fn extension(kind: &str) -> &'static str {
    match kind {
        "image/jpeg" => "jpg",
        "image/bmp" => "bmp",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => "png",
    }
}

/// Where a file named inside another lies: under `folder` as written, else by its bare name in `folder` (writers put
/// the path of their own disk there). Never outside `folder`.
pub fn beside(folder: &Path, name: &str) -> Option<PathBuf> {
    let name = name.trim().trim_matches('"').replace('\\', "/");
    let inside = Path::new(&name)
        .components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    let bare = name
        .rsplit('/')
        .next()
        .filter(|n| !n.is_empty() && *n != "..")?;
    [inside.then(|| folder.join(&name)), Some(folder.join(bare))]
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
}

/// Reads what the readers found; None for one that is missing or cannot be used, said in `warnings`.
pub fn load(
    found: Vec<Found>,
    folder: Option<&Path>,
    warnings: &mut Vec<Text>,
) -> Vec<Option<Picture>> {
    let mut missing = |name: &str, why: &'static str| {
        warnings.push(text!(
            "The picture \"{name}\" {why}, so the part came in without it.",
            name = name,
            why = Text::from(why)
        ));
        None
    };
    found
        .into_iter()
        .map(|f| {
            let picture = match f {
                Found::Held(p) => p,
                Found::Named(name) => {
                    let Some(path) = folder.and_then(|f| beside(f, &name)) else {
                        return missing(&name, msg!("is not beside the file"));
                    };
                    let small = std::fs::metadata(&path).is_ok_and(|m| m.len() <= MOST_BYTES);
                    let Some(bytes) = small.then(|| std::fs::read(&path).ok()).flatten() else {
                        return missing(&name, msg!("cannot be read"));
                    };
                    Picture {
                        name: super::display_name(&path),
                        bytes,
                    }
                }
            };
            if kind(&picture.bytes).is_none() {
                return missing(
                    &picture.name,
                    msg!("is damaged or of a kind tricky3D does not read"),
                );
            }
            Some(picture)
        })
        .collect()
}

/// One colour for the part when all its triangles have the same, else one per triangle.
pub fn settle(colors: Vec<[u8; 3]>) -> (Option<[u8; 3]>, Option<Vec<u8>>) {
    let first = colors.first().copied();
    if colors.iter().all(|c| Some(*c) == first) {
        (first, None)
    } else {
        (first, Some(colors.into_flattened()))
    }
}

/// The mean of a triangle's corner colours.
pub fn mean(colors: [[u8; 3]; 3]) -> [u8; 3] {
    std::array::from_fn(|k| {
        (colors.iter().map(|c| u32::from(c[k])).sum::<u32>() + 1).div_euclid(3) as u8
    })
}

/// What a part going to a file is painted with: a colour per triangle, and pictures over them.
#[derive(Clone, Debug, Default)]
pub struct Look {
    pub colors: Vec<[u8; 3]>,
    pub paint: Option<Paint>,
}

/// `parts[i]`'s look, when it has one that fits its triangles.
pub fn look_of(looks: &[Option<Look>], i: usize, triangles: usize) -> Option<&Look> {
    looks.get(i)?.as_ref().filter(|l| {
        l.colors.len() == triangles
            && l.paint
                .as_ref()
                .is_none_or(|p| p.picture.len() == triangles && p.uv.len() == 6 * triangles)
    })
}

const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn to_base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().fold(0u32, |n, &b| n << 8 | u32::from(b)) << (8 * (3 - chunk.len()));
        for k in 0..4 {
            let digit = DIGITS[(n >> (18 - 6 * k)) as usize & 63];
            out.push(if k <= chunk.len() { digit as char } else { '=' });
        }
    }
    out
}

pub fn from_base64(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=').as_bytes();
    let mut out = Vec::with_capacity(text.len() / 4 * 3 + 2);
    for chunk in text.chunks(4) {
        let mut n = 0u32;
        for &c in chunk {
            let digit = match c {
                b'A'..=b'Z' => c - b'A',
                b'a'..=b'z' => c - b'a' + 26,
                b'0'..=b'9' => c - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return None,
            };
            n = n << 6 | u32::from(digit);
        }
        n <<= 6 * (4 - chunk.len());
        out.extend(&n.to_be_bytes()[1..][..(chunk.len() * 6 / 8).min(3)]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_goes_there_and_back() {
        for (bytes, text) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foob", "Zm9vYg=="),
        ] {
            assert_eq!(to_base64(bytes.as_bytes()), text);
            assert_eq!(from_base64(text).unwrap(), bytes.as_bytes());
        }
        let all: Vec<u8> = (0..=255).collect();
        assert_eq!(from_base64(&to_base64(&all)).unwrap(), all);
        assert!(from_base64("a*b=").is_none());
    }
}
