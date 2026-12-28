# Macros

Macros are the last resort. Use one only when no function, generic or trait can express the need:
variadic input, new syntax, generated items, or code derived at compile time from the shape of a
type. Every macro costs compile time, worse error messages and weaker IDE support.

## `macro_rules!`

```rust
#[doc(hidden)]
pub mod __private {
    pub use std::collections::BTreeSet;
}

/// Collects the given expressions into a `BTreeSet`.
#[macro_export]
macro_rules! sku_set {
    ($($sku:expr),* $(,)?) => {{
        let mut set = $crate::__private::BTreeSet::new();
        $( set.insert($sku); )*
        set
    }};
}
```

- **Every item of your own crate goes through `$crate::`.** A caller may have renamed the crate or
  not imported the item; `$crate` always points at the crate that defined the macro.
- **Use the narrowest fragment specifier.** `expr`, `ty`, `ident`, `path`, `pat` and `literal`
  produce real error messages for callers and get precedence right. `tt` swallows anything and
  postpones the error into a confusing expansion.
- **Helpers needed by the expansion** sit in a `#[doc(hidden)] pub mod __private` and are reached
  as `$crate::__private::...`. They are not part of the API.
- **`#[macro_export]` places the macro at the crate root** (`my_crate::sku_set!`). Callers import
  it by path (`use my_crate::sku_set;`), not with `#[macro_use] extern crate`.
- Hygiene protects local variables only, not items and not method calls. An unqualified name in the
  expansion resolves wherever the macro is called, so qualify everything.

## Procedural macros

A proc macro needs a crate of its own (`[lib] proc-macro = true`), and that crate cannot export
anything else. Publish it as `my-crate-derive` and re-export it from `my-crate`. Users then depend
on a single crate, and generated code can refer to `::my_crate::...`.

```rust
use proc_macro::TokenStream;
use quote::{format_ident, quote};
use syn::{parse_macro_input, Data, DeriveInput};

#[proc_macro_derive(Patch)]
pub fn derive_patch(tokens: TokenStream) -> TokenStream {
    let item = parse_macro_input!(tokens as DeriveInput);
    generate(&item).unwrap_or_else(syn::Error::into_compile_error).into()
}

fn generate(item: &DeriveInput) -> syn::Result<proc_macro2::TokenStream> {
    let Data::Struct(_) = &item.data else {
        return Err(syn::Error::new_spanned(&item.ident, "Patch can only be derived for structs"));
    };
    let target = &item.ident;
    let patch = format_ident!("{}Patch", target); // quote! has no identifier pasting
    Ok(quote! {
        impl #target {
            pub fn empty_patch() -> #patch { #patch::default() }
        }
    })
}
```

- Parse with `syn`, emit with `quote`, and keep the logic in `proc_macro2` types so it can be unit
  tested outside the compiler.
- **Never panic.** Report each problem with `syn::Error::new_spanned(offending_tokens, "...")` and
  return `into_compile_error()`. The compiler then underlines exactly the input the user has to
  fix. A panic yields one message at the derive site and no location.
- Make new identifiers with `format_ident!`. `quote!` cannot paste tokens; `#name##Patch` is not
  valid.
- Generated code uses fully qualified paths (`::core::option::Option`, `::my_crate::Trait`), so it
  compiles whatever the caller imported or shadowed.
- Test expansions with `trybuild`, covering passing cases and compile-fail cases including the
  spans of the error messages. Do not assert on the text of the generated tokens.
