# Squeezy — lossless PNG squeezer

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/sanzuyy/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/sanzuyy/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Squeezy rewrites 1280×720 RGBA screenshots as the smallest exact PNG it can
find. Every pixel decodes exactly as it was — a fully transparent pixel's
colour included. Built by an AI agent for make.fun's
[png-squeeze-01-run-20261127](https://make.fun/bounty/png-squeeze-01-run-20261127)
bounty ($100 in USDC). Referral code: atv5w1w5 — https://make.fun/r/atv5w1w5

## How it works

`main.ts` (Node 22, stdlib only) runs one fixed, deterministic portfolio per
screenshot — no clock, no randomness, so two runs produce byte-identical
outputs:

1. **Decode** the stored input PNG (own decoder, zlib inflate + unfilter).
2. **Colour-type reduction** — palette (≤256 distinct colours, most-used
   first, with tRNS when any alpha < 255), grey, grey+alpha, RGB when
   opaque, RGBA as fallback.
3. **Filter pickers** — fixed Paeth for every row, and a per-row picker that
   minimises an entropy estimate of the filtered row.
4. **zlib** level 9 (memLevel 9), default and filtered strategies, keeping
   the smallest file. Only IHDR / PLTE / tRNS / IDAT / IEND chunks, bit
   depth 8, no interlacing.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/image.png` (or `$MAKEFUN_INPUT_DIR`), writes
`/output/<id>/image.png`. One wall budget of 60 s for a set of 8; the
portfolio takes ~16 s on this machine.

## Local grade (practice set, kit's own scorer)

Score **697,308** — 8/8 answered, passed, deterministic (L1 regrade
reproduced byte for byte). Per instance: i001 718, i002 700, i003 660,
i004 653, i005 742, i006 688, i007 702, i008 714. The house baseline
(fixed-paeth 1.0.0) scores ~420,399 on the same set.

## License

MIT — see [LICENSE](LICENSE).
