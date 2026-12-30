//! Messages for the window: an English text with named values, `{"text": "{n} holes closed", "values": {"n": 12}}`.
//! The window fills it in, in its own language (src/texts.ts, `tm`); src/locales/*.json holds the translations.
//!
//! `text!` makes one, `text!("{n} hole" | "{n} holes", n = n)` one with a count, and `msg!` marks a fixed text the
//! window translates where it shows it (labels, steps). scripts/locales.mjs collects all three. `{n}` always means a
//! count, so a language may give it plural forms.

use std::borrow::Cow;
use std::fmt;
use std::ops::Deref;

use serde::ser::{Serialize, SerializeMap, Serializer};

/// A message with its English wording ready: it reads, compares and prints as that `str`.
#[derive(Clone)]
pub struct Text {
    english: String,
    template: Cow<'static, str>,
    one: Option<&'static str>,
    values: Vec<(&'static str, Value)>,
    /// Stands inside a sentence, so without its capital.
    mid: bool,
}

#[derive(Clone)]
pub enum Value {
    Number(i64),
    /// Shown as it is: a name, or a number already written out.
    Plain(String),
    /// Translated on its own first.
    Text(Text),
}

impl Text {
    /// For `text!`. `one` is the wording for a count (`n`) of one.
    pub fn new(
        one: Option<&'static str>,
        template: &'static str,
        values: Vec<(&'static str, Value)>,
    ) -> Text {
        let single = one.filter(|_| {
            (values.iter()).any(|(name, value)| *name == "n" && value.to_string() == "1")
        });
        Text {
            english: fill(single.unwrap_or(template), &values),
            template: Cow::Borrowed(template),
            one,
            values,
            mid: false,
        }
    }

    /// A name inside a sentence: "the tolerance".
    pub fn mid(name: &'static str) -> Text {
        Text {
            english: name.to_lowercase(),
            mid: true,
            ..Text::from(name)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.english
    }
}

/// `template` with each `{name}` replaced by its value.
fn fill(template: &str, values: &[(&'static str, Value)]) -> String {
    let mut out = String::with_capacity(template.len() + 16);
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let value = rest.find('}').and_then(|end| {
            let (_, value) = values.iter().find(|(name, _)| *name == &rest[1..end])?;
            Some((end, value))
        });
        match value {
            Some((end, value)) => {
                out.push_str(&value.to_string());
                rest = &rest[end + 1..];
            }
            None => {
                out.push('{');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

/// "a and b", "a, b": one message out of several.
pub fn join(list: Vec<Text>, with: fn(Text, Text) -> Text) -> Text {
    list.into_iter().reduce(with).unwrap_or_default()
}

pub fn and(list: Text, last: Text) -> Text {
    crate::text!("{list} and {last}", list = list, last = last)
}

pub fn comma(list: Text, last: Text) -> Text {
    crate::text!("{list}, {last}", list = list, last = last)
}

/// Two sentences, one after the other.
pub fn then(first: Text, second: Text) -> Text {
    crate::text!("{first} {second}", first = first, second = second)
}

impl fmt::Display for Value {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Value::Number(n) => n.fmt(f),
            Value::Plain(text) => f.write_str(text),
            Value::Text(text) => text.fmt(f),
        }
    }
}

impl Default for Text {
    fn default() -> Text {
        Text::from("")
    }
}

/// A fixed text; the window translates it when a language has it.
impl From<&'static str> for Text {
    fn from(text: &'static str) -> Text {
        Text {
            english: text.to_string(),
            template: Cow::Borrowed(text),
            one: None,
            values: Vec::new(),
            mid: false,
        }
    }
}

/// A text made without a template: it shows as it is.
impl From<String> for Text {
    fn from(text: String) -> Text {
        Text {
            english: text.clone(),
            template: Cow::Owned(text),
            one: None,
            values: Vec::new(),
            mid: false,
        }
    }
}

impl Deref for Text {
    type Target = str;
    fn deref(&self) -> &str {
        &self.english
    }
}

impl fmt::Display for Text {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        self.english.fmt(f)
    }
}

impl fmt::Debug for Text {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        fmt::Debug::fmt(&self.english, f)
    }
}

impl PartialEq for Text {
    fn eq(&self, other: &Text) -> bool {
        self.english == other.english
    }
}

impl Eq for Text {}

impl PartialEq<str> for Text {
    fn eq(&self, other: &str) -> bool {
        self.english == other
    }
}

impl PartialEq<&str> for Text {
    fn eq(&self, other: &&str) -> bool {
        self.english == *other
    }
}

impl PartialEq<String> for Text {
    fn eq(&self, other: &String) -> bool {
        self.english == *other
    }
}

impl Serialize for Text {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        let mut map = to.serialize_map(None)?;
        map.serialize_entry("text", &self.template)?;
        if let Some(one) = self.one {
            map.serialize_entry("one", one)?;
        }
        map.serialize_entry("values", &Values(&self.values))?;
        if self.mid {
            map.serialize_entry("mid", &true)?;
        }
        map.end()
    }
}

struct Values<'a>(&'a [(&'static str, Value)]);

impl Serialize for Values<'_> {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        to.collect_map(self.0.iter().map(|(name, value)| (name, value)))
    }
}

impl Serialize for Value {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        match self {
            Value::Number(n) => to.serialize_i64(*n),
            Value::Plain(text) => to.serialize_str(text),
            Value::Text(text) => text.serialize(to),
        }
    }
}

/// What `text!` accepts as a value.
pub trait ToValue {
    fn to_value(&self) -> Value;
}

impl<T: ToValue + ?Sized> ToValue for &T {
    fn to_value(&self) -> Value {
        (**self).to_value()
    }
}

impl ToValue for Text {
    fn to_value(&self) -> Value {
        Value::Text(self.clone())
    }
}

impl ToValue for str {
    fn to_value(&self) -> Value {
        Value::Plain(self.to_string())
    }
}

impl ToValue for String {
    fn to_value(&self) -> Value {
        Value::Plain(self.clone())
    }
}

macro_rules! numbers {
    ($($kind:ty),*) => {$(
        impl ToValue for $kind {
            fn to_value(&self) -> Value {
                i64::try_from(*self).map_or_else(|_| Value::Plain(self.to_string()), Value::Number)
            }
        }
    )*};
}
numbers!(u8, u16, u32, u64, usize, i32, i64);

macro_rules! written {
    ($($kind:ty),*) => {$(
        impl ToValue for $kind {
            fn to_value(&self) -> Value {
                Value::Plain(self.to_string())
            }
        }
    )*};
}
written!(f32, f64, char, serde_json::Value);
written!(
    std::io::Error,
    serde_json::Error,
    quick_xml::Error,
    tauri::Error
);
written!(zip::result::ZipError, tobj::LoadError);

/// A message: `text!("Moved {part} by {mm} mm.", part = name, mm = 3)`.
#[macro_export]
macro_rules! text {
    ($one:literal | $other:literal $(, $name:ident = $value:expr)* $(,)?) => {
        $crate::texts::Text::new(
            Some($one),
            $other,
            vec![$((stringify!($name), $crate::texts::ToValue::to_value(&$value))),*],
        )
    };
    ($text:literal $(, $name:ident = $value:expr)* $(,)?) => {
        $crate::texts::Text::new(
            None,
            $text,
            vec![$((stringify!($name), $crate::texts::ToValue::to_value(&$value))),*],
        )
    };
}

/// Marks a fixed text for translation; it stays the same `&'static str`. A second text says what is
/// meant when one English word has two meanings; the window gives the same one to `t`.
#[macro_export]
macro_rules! msg {
    ($text:literal $(, $context:literal)?) => {
        $text
    };
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn a_message_reads_in_english_and_crosses_with_its_values() {
        let many = text!("{n} hole closed" | "{n} holes closed", n = 12);
        assert_eq!(many, "12 holes closed");
        assert_eq!(
            serde_json::to_value(&many).unwrap(),
            json!({"text": "{n} holes closed", "one": "{n} hole closed", "values": {"n": 12}})
        );
        assert_eq!(text!("{n} hole" | "{n} holes", n = "1"), "1 hole");
        let nested = text!("{what} in \"{name}\"", what = many, name = "a {n} b");
        assert_eq!(nested, "12 holes closed in \"a {n} b\"");
        assert_eq!(
            serde_json::to_value(&nested).unwrap()["values"]["what"]["values"]["n"],
            12
        );
    }

    #[test]
    fn braces_that_name_no_value_stay() {
        assert_eq!(text!("a { is never closed"), "a { is never closed");
        assert_eq!(text!("{a} {b}", a = 1), "1 {b}");
    }
}
