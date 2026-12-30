# Household Fair Play

A Home Assistant integration and dashboard card for sharing household jobs the
Fair Play way: each job is a card, and whoever
holds a card owns the whole job.

Owning a job means all three parts of it:

- **Noticing:** knowing it needs doing.
- **Planning:** sorting out what's needed before it's done.
- **Doing:** actually doing it.

The board has one column per person plus an **Unassigned** deck. You can drag
cards between columns, edit them in a sheet that saves as you type, and make a
new card or copy an existing one in one tap. Every open screen updates live, so
two people can deal cards from their own phones at the same time.

This is cards only. Scheduling and the wider house rhythm belong elsewhere.

## What a card holds

| Field | What it's for |
| --- | --- |
| Title | The job, in your own words |
| Kind | Daily or weekly, or Project |
| Held by | A person, or the unassigned deck |
| Noticing | Short list of steps, one per line |
| Planning | Short list of steps, one per line |
| Doing | Short list of steps, one per line |
| Minimum standard | What "done well enough" looks like, agreed together |
| Notes | Anything else |

There are no starter cards: you make your own.

## Linking jobs

If you use the Household Management (Jobs) integration, a card can hold the
jobs that make up its Doing part.

- **Link jobs:** in a card's editor, tap **Link jobs**, search, and tick jobs.
  They're grouped by room. A job can only be on one card, so a job that's
  already on another card shows that card's name and can't be ticked.
- **Chips:** linked jobs show as chips on the card and in its editor. An
  overdue job is flagged, and the card says how many are overdue. Tap a chip
  to open the job in Jobs. With an older Jobs card, it opens the job's details
  in Home Assistant instead.
- **Unlinked:** the **Unlinked** button at the top of the board lists the jobs
  that aren't on any card yet, by room.

Whoever holds a card owns its jobs. Linking a job to a dealt card, or dealing a
card to someone, sets each linked job's owner in Jobs to that person, through
Jobs' `update_job` action. If someone changes a linked job's owner in Jobs,
Fair Play sets it back, so the card is the one place to change it. A card in
the unassigned deck leaves its jobs' owners as they are.

Copying a card doesn't copy its linked jobs. Fair Play only stores each job's
id and reads everything else from Jobs' documented API (version 1); Jobs
doesn't know about Fair Play.

## Rating cards privately

Each person can rate every card **Light**, **Medium** or **Heavy**: how heavy
it would feel for them to hold. Pick **My rating** in a card's editor. Your
rating is yours alone, and nobody else's screen shows it, until someone taps
**Reveal weights** at the top of the board. That switch is shared, so both of
you see the same thing. Once revealed, each card shows everyone's rating and
highlights the cards where you differ. Tap **Hide weights** to put them away
again.

While ratings are hidden, a card shows your own rating and how many people
have rated it, without saying what they picked. There's no scoring: the
ratings are only there to talk about when you deal the cards.

To rate, your Home Assistant login has to be linked to one of the people on
the board (**Settings > People**, then the person's user). Copying a card
doesn't copy its ratings.

This is privacy between the people using the board, not a security feature.
Home Assistant admins can still read the ratings in Home Assistant's storage
files and backups.

## Install

1. In HACS, open the menu, choose **Custom repositories**, and add
   `https://github.com/Snawboll/household-fair-play` as an **Integration**.
2. Download **Household Fair Play** and restart Home Assistant.
3. Go to **Settings > Devices & services > Add integration** and pick
   **Household Fair Play**.
4. Pick the people who share the jobs (their Home Assistant **person**
   entities). Each person gets a column, in the order you pick them.
5. Leave **Show Fair Play in the sidebar** on to get a full-page board in the
   sidebar for every user.

You can change the people later with **Configure** on the integration. Cards
held by someone you remove go back to the unassigned deck.

Everyone with a Home Assistant login can use the board, including non-admin
users, so it works from the Companion app on each person's phone.

## Add the card to a dashboard

The integration loads the card for you, so there's no dashboard resource to
add. Edit a dashboard, add a card, and search for **Fair Play cards**, or use
YAML:

```yaml
type: custom:fair-play-card
```

Options:

| Option | Default | Meaning |
| --- | --- | --- |
| `title` | `Fair Play` | Heading on the card. `false` hides it. |
| `show_unassigned` | `true` | Show the unassigned deck. |

The card is full width in a sections view. On narrow screens the columns stack.

## Using it

- **Move a card:** drag it. With a mouse, drag from anywhere on the card. On a
  touch screen, drag from the grip on its left edge, so the page still scrolls
  normally. Or use the card's **⋮** menu: **Move to**, **Move up** and
  **Move down**.
- **Edit a card:** tap it. Changes save as you type. Close with **Done**, the
  cross, a tap outside, Escape, or the phone's Back button.
- **New card:** the **+** on a column opens a new card form for that column.
  Nothing is saved until you press **Create**. **Cancel**, Escape or the
  phone's Back button throws the form away.
- **Copy a card:** **Duplicate** in the card's menu or in the editor opens the
  same form, filled in from the original. The copy is saved only when you
  press **Create**, and goes just below the original. Ratings aren't copied.
- **Delete a card:** **Delete** in the editor, then tap again to confirm.

## Where the data lives

Cards are stored in Home Assistant's own storage
(`.storage/household_fair_play`), so they're included in Home Assistant
backups. Nothing leaves your Home Assistant.

## For developers

### Websocket API

All commands are open to any signed-in user.

| Command | Fields | Returns |
| --- | --- | --- |
| `household_fair_play/subscribe` | | Sends `{people, me, reveal_ratings, cards}` now and after every change |
| `household_fair_play/list` | | `{people, me, reveal_ratings, cards}` |
| `household_fair_play/cards/create` | `owner`, `after` (optional card id), any card field | `{card}` |
| `household_fair_play/cards/update` | `card_id`, any card field | `{card}` |
| `household_fair_play/cards/move` | `card_id`, `owner` (or `null`), `index` (optional) | `{card}` |
| `household_fair_play/cards/duplicate` | `card_id` | `{card}` (the copy) |
| `household_fair_play/cards/delete` | `card_id` | |
| `household_fair_play/cards/rate` | `card_id`, `rating` (`light`, `medium`, `heavy` or `null`) | `{card}` |
| `household_fair_play/board/reveal` | `reveal` (true or false) | `{reveal_ratings}` |
| `household_fair_play/cards/link_jobs` | `card_id`, `job_ids` (the card's whole list) | `{card}` |

Card fields: `title`, `card_type` (`regular` or `project`), `noticing`,
`planning`, `doing` (lists of strings), `minimum_standard`, `notes`. A card
also has `id`, `owner`, `position`, `created_at`, `updated_at`,
`linked_jobs` (job ids from Jobs), `ratings` and `rated_count`.

`me` is the person on the board linked to the Home Assistant user making the
call, or `null`. A rating is always saved as that person's: the API takes no
person from the caller. Every answer and update shows only the caller's own
rating in `ratings` unless `reveal_ratings` is on, while `rated_count` always
says how many people have rated.

### Tests

```sh
pip install -r requirements_test.txt
pytest

npm ci
npm test
```

The card is a single plain JavaScript file with no build step:
`custom_components/household_fair_play/frontend/fair-play-card.js`.
