# Security

## What the attack surface actually is

Worth stating plainly, because it is unusually small: Drawerforge is a set of static
pages. There is no server, no database, no account, no session, no analytics and no
third-party script. Nothing you enter is transmitted anywhere (apart from the report link described
below, which you press yourself) — the geometry is computed in your browser and the files
are generated there.

A layout is carried in the URL fragment so a link can be shared. Fragments are not
sent to servers by browsers. The layout holds the drawer dimensions, the bin settings and
any notes you type on a bin, so a link you share carries those notes with it. It holds
nothing else about you. Your saved drawers are kept in your browser's local storage, on
your device, and can be exported to a design file to move to another device.

There is one place the layout does leave your browser, and only when you ask it to: the
"Report a problem with this design" link in the footer of each tool opens GitHub's bug form
with the layout link in the address. Because it is in the address, GitHub receives it,
notes included, when you follow the link, before you decide whether to press Submit. If a
note is private, clear the "Layout link" box in the form (or remove the note first).

That leaves a short list of things that would count as a vulnerability here:

- a crafted layout link that executes script when opened (the URL is parsed by the page)
- a crafted layout link that makes the page hang or exhaust memory
- a crafted design file (`.json`) that executes script, hangs the page or writes absurd
  values into the saved drawers when it is imported from another device
- an exported file name, or an entry in the ZIP, that escapes its folder when unpacked
- an exported STL or 3MF that could harm a slicer that opens it
- the service worker's offline copy of the site serving something it should not
- anything else reaching the network, since nothing should (the report link below is the
  one thing that does, and only when you follow it)

## Reporting

Please report privately rather than opening a public issue, using
[GitHub's private vulnerability reporting](https://github.com/Oliver-Johnson/DrawerForge/security/advisories/new)
on this repository.

Include what you did, what happened, and a layout link if one is involved. You will
get an acknowledgement, and credit in the fix unless you would rather not.

## Supported versions

The deployed site is the only supported version. It is built from `main` on every
push, so a fix reaches users shortly after it merges. A tab that is already open keeps
running the version it loaded until it is reloaded, and an installed or offline copy
updates the next time it is opened with a connection.
