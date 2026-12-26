# Dish-form icons: source

The dish-form icons on the image tile (DESIGN 4.6 step 1, AC-02-38; issue #285) are **Microsoft Fluent Emoji**,
"Flat" style, vendored as plain SVG files (no npm package).

- Repository: https://github.com/microsoft/fluentui-emoji
- Licence: MIT, "Copyright (c) Microsoft Corporation." (full text in `LICENSE` next to this file)
- Commit: `1ffb34c752ecf5d402f04cfb4b392c77f57c54bc` (the `main` head on 2026-12-26; the repo has no release tags)
- Fetched: 2026-12-26, unchanged, from
  `https://raw.githubusercontent.com/microsoft/fluentui-emoji/1ffb34c752ecf5d402f04cfb4b392c77f57c54bc/assets/<Asset name>/Flat/<file>`
- Checked before commit: each file holds only `svg`, `g`, `path`, `rect`, `defs` and `clipPath` elements; no script,
  no event attribute, no link or external reference (the only `url()` is Oden's own `#clip` id).

| File | Fluent asset | `eat_format` | Source path (at the commit above) | sha256 |
|---|---|---|---|---|
| `curry_rice_flat.svg` | Curry rice | `rice_plate` | `assets/Curry rice/Flat/curry_rice_flat.svg` | `d33707bc98c6cfb8748da1e7b213d6a3e910aa7d969c7d343222c62d72717740` |
| `cooked_rice_flat.svg` | Cooked rice | `rice_cooked_in` | `assets/Cooked rice/Flat/cooked_rice_flat.svg` | `e0c90595db3d7575f7e887012ec32dc6c6895ea200f636473dc12cfbe541e85c` |
| `steaming_bowl_flat.svg` | Steaming bowl | `noodle_soup` | `assets/Steaming bowl/Flat/steaming_bowl_flat.svg` | `3aede2bd98b87da9f951314237c4b9f80320c43e32937e8d27b811d10c3ce7de` |
| `spaghetti_flat.svg` | Spaghetti | `noodles_tossed` | `assets/Spaghetti/Flat/spaghetti_flat.svg` | `8d35001c9ad57082e2adc282d4f0254f4fc32f586e2b2fec6cdf2ca43ddd81f3` |
| `pot_of_food_flat.svg` | Pot of food | `soup_stew_bowl` | `assets/Pot of food/Flat/pot_of_food_flat.svg` | `6595d6b8d7dbab2003dc9a3524358c5dd78e39871c0d3a59c9aa0f3787531354` |
| `stuffed_flatbread_flat.svg` | Stuffed flatbread | `wrap_bread` | `assets/Stuffed flatbread/Flat/stuffed_flatbread_flat.svg` | `61d96f80392e312ed50aff186b79aff75084348d4701eb79281118226f89c156` |
| `dumpling_flat.svg` | Dumpling | `dumpling_bun` | `assets/Dumpling/Flat/dumpling_flat.svg` | `985691cfc2ade1dd846e984a568a44731955dab37969755fea6c8b221f5b7767` |
| `fondue_flat.svg` | Fondue | `shared_pot` | `assets/Fondue/Flat/fondue_flat.svg` | `d4e08ba96faa039b5b680f30e421d8bd5455882086f63323214d9ae8b8ca1f8a` |
| `pancakes_flat.svg` | Pancakes | `pancake` | `assets/Pancakes/Flat/pancakes_flat.svg` | `621f68f3d0eeabd0a7a226823d7e08a0c6649f266e43cab87263132c6fd483c5` |
| `sushi_flat.svg` | Sushi | `rice_roll` | `assets/Sushi/Flat/sushi_flat.svg` | `dda232145fe8759d69fdd65b25c504ebdba40a9cd2481d1cf409db0d9481c6ac` |
| `oden_flat.svg` | Oden | `skewer_handheld` | `assets/Oden/Flat/oden_flat.svg` | `1c883646de8d09275ad6d7e8a3e953960ca59c8cd7308c2eebf7a6cc065c3c2f` |
| `green_salad_flat.svg` | Green salad | `salad` | `assets/Green salad/Flat/green_salad_flat.svg` | `f1b681c4eff76f54d9a3e76b27b1fa14e0fa654c635265f631956388bf1cae1a` |
| `fork_and_knife_with_plate_flat.svg` | Fork and knife with plate | `plate`, and the fallback | `assets/Fork and knife with plate/Flat/fork_and_knife_with_plate_flat.svg` | `c4745d563e1587989ed8a1cd0f4b39ef2b40fc7a97c29382102652195db4a8df` |
| `bowl_with_spoon_flat.svg` | Bowl with spoon | `porridge` | `assets/Bowl with spoon/Flat/bowl_with_spoon_flat.svg` | `562b461a8f1ca694b9f0cda2fac460e7b0a27606594b4228b4fa9555749c985c` |

The mapping itself lives in code (`apps/web/src/features/dish-card/dish-form-icon.ts`); to add or swap an icon,
change DESIGN 4.6 first, then fetch the new file the same way and add its row here.
