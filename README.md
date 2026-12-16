# modal-resonator

A modal resonator for Cécile, in the spirit of the resonator in Mutable Instruments Elements:
a bank of up to 64 resonant modes, the partials of a string, a bar, a bell or a plate,
all excited by whatever comes into `input`. It makes no sound by itself: strike it with
short pulses, bow or blow it with noise, or run any audio through it.

```
#import @t4sty/cecile-modal-resonator as resonator
clock @bpm=120 @pulseWidth=0.002 > gain @gain=0.1 > resonator @frequency=C3 @damping=0.3 > out
```

A 1 ms pulse twice a second strikes a string tuned to C3.

## How it works

Every mode is a sine that starts when the input excites it and dies away. Each one has
its own frequency, set by `frequency` and `structure`, its own decay time, set by
`damping` and `brightness`, and its own level, set by `position`. Modes above 45% of the
sample rate are left out, so high notes use fewer modes, and fewer CPU cycles, than low ones.

Frequency, structure and damping change the modes themselves, so turning them while the
resonator rings bends what's ringing. So do `position` and `brightness`: they set how
loud each mode is heard, gliding over 16 samples so a fast sweep doesn't click.

A strike is as loud whatever the damping: damping only sets how long it rings. A
continuous excitation, such as noise, builds up instead, and the longer the decay the more
it does. A peak limiter at the outlets keeps everything within ±1, with an instant attack
and a 0.3 s release. Keep the input down (a `gain` of 0.1 to 0.2 before the resonator) to
leave room for strikes, or let the limiter ride a loud bowed sound.

## Inlets

| Name | What it does |
|------|--------------|
| `input` | The excitation: pulses, bursts of noise, any audio. |
| `frequency` | The frequency of the first mode, in Hz (`@frequency=C3` works). 220 by default. |
| `structure` | How the partials are spread, 0 to 1. Towards 0 they get closer together than harmonics (bells, gongs). Around 0.3 (0.26 to 0.34) they are exactly harmonic (a string), the default. Above, they spread out more and more (a stiff string, then bars and plates). |
| `brightness` | How long the high modes ring compared to the low ones, 0 to 1. At 0 they die out fast and start quieter, a dark, wooden sound. At 1 they ring as long as the fundamental, a bright, metallic one. 0.5 by default. |
| `damping` | How long it rings, 0 to 1: about 30 s at 0, 1 s at 0.5, 30 ms at 1. 0.4 by default. |
| `position` | Where along the object it's listened to, 0 to 1: each mode is heard at `cos(π × i × position)`, i counting modes from 0. At 0 every mode is there. At 0.5 every other mode drops out, a hollow, clarinet-like sound. Sweep it slowly for a phaser-like movement. 0.3 by default. |

All the params can be patched, and are read every 16 samples.

## Outlets

| Name | What it does |
|------|--------------|
| `output` | All the modes. |
| `odd` | The odd modes only: the 1st (the fundamental), the 3rd, the 5th, … |
| `even` | The even modes only: the 2nd, the 4th, … |

`odd` and `even` always add up to `output`. Send them to the two sides of a `merge` for a
wide stereo image, as Elements and Rings do:

```
#import @t4sty/cecile-modal-resonator as resonator
noise > gain @gain=0.1 > resonator:bowed @frequency=G2 @damping=0.1 @structure=0.6
$resonator:bowed }odd > left{ merge > out
$resonator:bowed }even > right{ $merge
osc:lfo @frequency=0.1 > gain @gain=0.3 > position{ $resonator:bowed
```

Noise bows a slightly stiff string, and a slow LFO moves where it's listened to.

## Development

```
bun install
bun run dev       # rebuilds on change and serves the module on localhost, from port 5174
bun test          # the resonator, and the built processor run as Cécile runs it
bun run build     # src/ → dist/processor.js, the single file Cécile loads
```

With `bun run dev` running, `#import http://localhost:5174 as resonator` in Cécile loads
the local build; run the import again after a change to reload it. If 5174 is taken, e.g.
by another module's dev server, it picks the next free port and prints the `#import` to
use (`PORT=…` forces one).

`src/resonator.ts` is the DSP, free of AudioWorklet globals: `set` takes the params at
control rate, `tick` runs one sample. `src/processor.ts` only feeds it.

To publish, `npm publish`: `prepublishOnly` typechecks, tests and builds first. `dist/`
isn't committed: Cécile fetches modules from npm (through jsDelivr or unpkg), and
`prepublishOnly` builds it into the package.
