---
title: 'Accessibility'
description: Keyboard shortcuts, screen reader announcements, reduced motion, zoom, and known limits.
---

> English translation by the model, pending review.

The FatCat-AI web interface targets **WCAG 2.2 AA** (design in ADR 0055). This page lists what you can do with the keyboard, what a screen reader announces, how to reduce motion, and the known limits.

## Keyboard

Every main flow works with the keyboard alone: signing in, starting a conversation, sending a message, handling approvals, switching panels and changing settings. The first Tab on every page shows Skip to main content. The focused element gets a solid outline in the theme's accent colour.

| Keys                      | What it does                                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `Ctrl K` (`⌘ K` on macOS) | Open the command palette: search files, conversations and commands                                         |
| `Ctrl B` (`⌘ B` on macOS) | Collapse or expand the sidebar                                                                             |
| `Alt Shift A`             | Jump to the Approve button of the first pending approval (the current conversation first, then the others) |
| `Esc`                     | Close the command palette, a menu, a dialog or a drawer; focus goes back to the button that opened it      |
| `Enter`                   | Send the message from the input box; `Shift Enter` adds a new line                                         |
| `↑` `↓` `Home` `End`      | Move through the model menu, the theme menu, the palette results and the settings tabs                     |

Shortcuts are only a convenience: everything they do can also be reached with Tab. Commands with a shortcut show their keys on the right in the command palette. The approval shortcut is `Alt Shift A` so it does not take the single-letter keys screen readers use.

A new approval card does not take focus away from the input box.

## Screen readers

- **A reply is read once, when it is finished.** Nothing is announced while the model is still writing; the whole reply is read once it is done. Code blocks are read as "code omitted"; you can read everything in the message list (its role is "log"). Very long replies are cut after about 1,500 characters.
- **Status is announced from one place.** The page has a single announcement area. It reads: approval needed (with the approval summary), run failed (with the error summary), the next sentence of a continuous conversation queued, settings saved, and new pending approvals in other conversations.
- **When a form has an error**, focus moves to the field with the error and the screen reader reads the field together with the error text (`aria-invalid` and `aria-describedby`).
- **Images** in the conversation are read as "Image: file name"; thumbnails before sending and their remove buttons have names.

## Visual

- **Contrast**: in all five themes (Dark, Light, Tech, Nature, Cat) body text is at least 4.5:1 and controls and the focus outline at least 3:1, checked automatically (axe) on the home and settings pages in every theme. State is never shown by colour alone: approvals and errors also have text.
- **Reduced motion**: when the system asks for reduced motion (Windows "Animation effects" off, macOS "Reduce motion"), transitions and animations stop, the voice sphere draws a still picture, and loading spinners stop on their first frame (there is always text next to them).
- **Zoom**: at 200% zoom, or in a window only 320 px wide, pages do not scroll sideways; content wraps.

## Known limits

- Not yet tested item by item with NVDA, JAWS or VoiceOver; results will be added to this page.
- The session map is a canvas and needs a mouse; use the list / tree view on the Knowledge page to reach the same content.
- The voice-mode main screen (only the sphere) is built for speaking; screen reader users are better served by the text input mode.
- The sign-in, invite code, reset code, two-step verification and model profile forms work as described above; errors on other settings and admin pages are still only shown under the form and not yet linked to a field.
- WCAG AAA is not a goal, and there is no external certification.

If something does not work for you, please open an issue on GitHub with your browser, screen reader and steps.
