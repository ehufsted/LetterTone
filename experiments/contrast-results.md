# Minimum contrast: measurements

`contrast.html` runs the default poster (US Letter landscape, the sample text
fitted once) in each color mode, with fitted colors, at minimum contrasts
D = 0, 10, 20, 30 and 40 (L* steps). For each run it reports the mean color
error from afar (ΔE), the share of letters whose ink is within 10, 20 and 30
L* of the background, and the median L* difference.

The page expects these images in `experiments/img/` (not in the repository;
they were copied from the author's `common resources` folder): `monalisa.jpg`,
`mandrill.jpg`, `starryNight.jpg`, `koi.jpg`, `pearlEarring.jpg`. The rhino is
the app's own sample. Serve the folder and open
`experiments/contrast.html` (add `?images=koi,rhino` for a subset).

Measured 2026-12-30.

## Where letters vanish (D = 0)

| image | mode | ΔE | under 10 L* | under 20 L* | cause |
|---|---|---|---|---|---|
| rhino | free | 7.3 | 44% | 49% | white background; letters in the white surround are drawn in near-white |
| rhino | palette 4 | 7.5 | 51% | 68% | a fitted ink #ffffff on a #f2e9de background |
| pearlEarring | palette 4 | 7.6 | 61% | 61% | a navy ink #002533 on a near-black #220501 background |
| mandrill | palette 4 | 13.6 | 20% | 20% | red #ff0000 on gray #707163: far apart in hue, equal in lightness |
| koi | free | 2.8 | 3% | 8% | |
| mandrill, starryNight | free | 3.2, 0.7 | 3% | 4% | |
| monalisa | all modes | | 0–1% | 0–1% | dark ground, light letters: no problem |
| every image | duotone | | 0% | 0% | the single ink is always far from its ground |

## What a minimum costs (ΔE from afar)

| image | mode | D = 0 | 10 | 20 | 30 | 40 |
|---|---|---|---|---|---|---|
| rhino | free | 7.3 | 7.4 | 7.6 | 8.0 | 8.5 |
| monalisa | free | 3.2 | 3.4 | 3.3 | 3.4 | 3.7 |
| mandrill | free | 3.2 | 3.1 | 3.7 | 3.8 | 3.8 |
| starryNight | free | 0.7 | 1.3 | 1.4 | 1.4 | 1.5 |
| koi | free | 2.8 | 2.9 | 3.1 | 3.3 | 3.4 |
| pearlEarring | free | 3.4 | 3.4 | 3.6 | 3.8 | 4.7 |
| rhino | palette 4 | 7.5 | 7.9 | 7.9 | 7.9 | 8.3 |
| monalisa | palette 4 | 9.6 | 9.4 | 9.1 | 8.2 | 9.8 |
| mandrill | palette 4 | 13.6 | 14.3 | 13.8 | 17.4 | 15.8 |
| starryNight | palette 4 | 9.3 | 8.9 | 8.9 | 10.7 | 8.7 |
| koi | palette 4 | 7.1 | 7.1 | 7.6 | 7.6 | 8.0 |
| pearlEarring | palette 4 | 7.6 | 7.6 | 8.5 | 8.3 | 8.5 |
| starryNight | duotone | 17.4 | 18.1 | 18.1 | 18.1 | 18.1 |

Other duotones did not change. At every D > 0 no letter fell under D.

## Conclusion

D = 20 removes every letter within 20 L* of the background, on every image
and mode, for at most 0.9 ΔE (pearlEarring palette), and 0.1–0.7 elsewhere.
Above 20, free inks cost a little more each step, and palettes start to jump
(mandrill 13.8 to 17.4 at 30), because the k-means fit lands in different
optima. So the default is 20.
