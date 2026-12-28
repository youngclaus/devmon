# Making a devmon

A devmon file is JSON, named `Name.devmon.json`. Copy one of the examples here and change it, then add it with **devmon: Add a devmon from a file**. Adding the file again updates how it looks and keeps its level.

| Field | What it is |
|---|---|
| `id` | Lowercase letters, numbers and hyphens. Keep it the same when you change the drawing: progress is saved under it |
| `name` | Up to 20 letters, numbers, spaces, hyphens or apostrophes |
| `tint` | Its main colour, like `#4f9d3a`. The accent colour is worked out from it |
| `seed` | Any whole number. It shifts the colours slightly |
| `trait` | A word or two about its character |
| `move` | Its signature move: `name` and `about` |
| `start` | How its first stat points are split between `hp`, `atk`, `df` and `spd` |
| `from` | Optional: a line shown under its name |
| `forms` | Five drawings, each with a `type` ("puddle froglet") and a `grid` |

The five grids are 16, 20, 24, 28 and 32 squares wide and tall. It starts as the first and evolves at Lv.25, 50, 75 and 100. Each character is one pixel:

| | |
|---|---|
| `.` | empty |
| `o` | outline |
| `b` | body |
| `l` | light |
| `s` | shadow |
| `a` | accent |
| `e` | eye |

If something's wrong with the file, devmon says what and doesn't add it.
