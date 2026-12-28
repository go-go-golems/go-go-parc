---
title: '01 - Look before you touch'
tags:
- book
- art-direction
- worlds
status: active
type: article
created: '2026-12-28'
---

# 1. Look before you touch

After this chapter you can say what is wrong with a picture that everybody finds pretty, and you can find the number that is responsible. Nothing is changed yet.

## Twelve places that stay the same

Before the first change we photographed the gorge from twelve places. They lie 20 to 30 metres apart along the trail. The camera stands where the eyes of a walker are, 1.65 metres above the ground, and it looks along the way. One picture looks back.

![](_assets/01-before-sheet.jpg)
*The chapter before any change. The numbers say how many metres of the way lie behind the walker. 186_180 is the look back.*

The places stay the same until the end of the work. That rule has a reason. If you choose a new viewpoint each time, you choose the one from which your change looks best, and after ten rounds you compare ten flattering pictures with each other. A fixed place shows what a change did to a view that you were *not* thinking about.

Look at the sheet for a minute before you read on. Which pictures would you remember tomorrow?

## Seven questions for a picture

We asked every picture the same questions.

1. What is its subject?
2. Where is the strongest contrast, and is it at the subject?
3. What is near, what is in the middle, and what is far away?
4. What does it hide, and what does it promise?
5. Where does the light come from?
6. Where is it empty on purpose?
7. What says that somebody lives here?

The answers for First Light were sobering.

![](_assets/01-before-096.jpg)
*At 96 metres. The gate is the best thing in this chapter, and one sees it almost from the beginning.*

- **Subject.** It is the gate, from 96 to 164 metres. After 210 metres there is none. For a hundred metres one walks towards nothing.
- **Promise.** The gate stands in plain sight 68 metres before one reaches it. Nothing is hidden, so nothing can be revealed.
- **Near, middle, far.** There is a middle and a distance. Nothing stands close to the eye.
- **Light.** The rock is equally bright everywhere. In a chapter with this name, one cannot tell where the light comes from.
- **Emptiness.** Plants and stones lie everywhere, about equally far apart, on the floor and on the walls. That is neither full nor empty.
- **Life.** There are birds, three lines of footprints on the trail, and one small pile of stones with a note under it. We knew that they were there, and still had to search for them in the pictures.

![](_assets/01-before-250.jpg)
*At 250 metres. Try to say in one sentence what this picture is about.*

## What good pictures do

The library that draws this world belongs to a textbook with scenes of its own. We asked them the same questions.

![](_assets/01-reference-garden.jpg)
*A scene of the textbook. The brightest shape, the moon, touches the darkest one, the trunk.*

Here the subject is the tree. The brightest and the darkest surface of the whole picture meet at its trunk, so the eye goes there first. Small lights hang where the eye arrives. The other trees repeat its shape, smaller and paler, and so one feels how deep the wood is. The flowers stand in a band, and the ground in front of the roots is empty.

![](_assets/01-reference-valley.jpg)
*Another one. The arch frames a distance, and everything small gathers below it.*

![](_assets/01-reference-gate.jpg)
*The same model of a gate as in our gorge, in the valley for which it was made. The trail bends towards it, there is water on one side, and a taller tree stands behind it.*

The last picture is the most useful one, because the gate is the *same model* as ours. What makes it work is not the model.

## Squinting

Painters half close their eyes to see a picture without its details. A program can do that as well. It blurs the picture and keeps three tones: dark, middle and light.

![](_assets/01-squint.jpg)
*Above: four views of First Light, and what remains of them. Below: four scenes of the textbook.*

First Light has two tones. The floor is grey, and everything else is white. Nothing is dark. In the second picture the gate has the same tone as the floor it stands on, so it does not stand out from it, although it is thirty metres high.

We expected that numbers would show the same thing, and measured the average brightness of each picture and how much it varies. They did not. The variation lies between 0.10 and 0.12 for First Light, and between 0.10 and 0.14 for the textbook. The two groups overlap. What matters is not how much contrast a picture has, but *where* it lies. No average can tell you that, and your own half-closed eyes can.

The test has a limit too. The orange valley has only two tones as well, and still it works. Its colours do there what the tones do elsewhere. So take the test as a question to the picture, and not as a mark.

## From what one sees to the number

Now comes the step at which most of the time can be lost. The rock looks flat, so one would like to put something on it: more plants, more stones, more details. We looked for the cause first.

A shadow in this world comes from a map. The program looks at the scene from the direction of the sun and notes how far away the first thing is. Whatever lies behind that is in the shadow. The map cannot cover a whole world, so it covers a square around the walker. Its size is one number, in `luma/long.ts`:

```js
place('Spore Reach') … .extent(24)
```

It reaches 24 metres to each side of a point that lies 6 metres in front of the eyes. And for everything beyond it, the program that colours the surfaces contains this line, in `lib/stage.js`:

```glsl
if(max(abs(q.x-.5),abs(q.y-.5))>.495||q.z>.999)return sunPower;      // outside of the map, everything is in the light
```

That is the whole reason. The walls of the gorge are 24 metres high, and one looks along them for a hundred metres and more. Most of the rock in view lies outside of the map, so it *cannot* be in the shadow. A thousand plants would not have changed that. It was also a sensible decision for the scenes of the textbook, which are about fifty metres wide.

The other answers have causes of the same kind.

| What one sees | What causes it | Where |
| --- | --- | --- |
| Rock without shadow | The map of shadows ends after 24 metres. | `extent(24)` in `luma/long.ts` |
| The gate shows itself at once | The floor is 16 metres wide all along the gorge, and its bend is too gentle to hide anything. | `wide: 8` in `luma/valley.js` |
| Everything equally far apart | Of the seven rules for plants, none says that they gather. The word for that is `clump`, and other chapters use it. | `TABLE.gorge` in `luma/cast.js` |
| Nothing close to the eye | Large plants begin 3 to 11 metres beside the way. | `off` in the same rules |
| No subject after 210 metres | Two things were placed by hand, the gate and an arch, and both stand before that point. | `FIXED` in `luma/cast.js` |

## What to take along

- **Choose the viewpoints before the first change, and keep them.** Otherwise you compare your own favourites.
- **Say what you see before you say what you would add.** "The rock has no dark side" leads to a cause. "It needs more plants" leads to more plants.
- **Look for the strongest contrast.** If it is not at the subject, the picture is about something else.
- **A flat picture may be a technical limit.** Ask which number decides it, before you decorate it.

## Try it

Take three pictures of a place in any game, and squint at them with the script from the next chapter. Write down where the darkest and the brightest shape touch. If that is not where the designer wanted you to look, you have found something. If it is, you still do not know whether the place is good. You only know that it says clearly what it is about.
