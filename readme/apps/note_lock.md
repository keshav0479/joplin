# Note lock

Note lock lets you protect individual notes with a password. The body of a locked note and the files of its attachments are stored encrypted on your device and on the sync target, and they can only be read after you enter your note lock password.

This is different from [end-to-end encryption](https://github.com/laurent22/joplin/blob/dev/readme/apps/sync/e2ee.md). End-to-end encryption protects the data on the sync target, but once the notes are on your device anyone using the app can read them. Note lock protects specific notes on the device too, for example if someone else uses your computer or phone. The two features can be used together.

Note lock is available on the desktop and mobile apps. All devices that sync together need to run a version of Joplin that supports it.

## Turning on note lock

Note lock is turned off by default. To turn it on, open the [Configuration screen](https://github.com/laurent22/joplin/blob/dev/readme/apps/config_screen.md), go to the "General" section, show the advanced settings and enable "Enable note lock". The "Note lock" section then appears in the configuration screen, and the note lock actions appear in the menus.

## Setting up the password

Open the configuration screen and go to the "Note lock" section, then enter a password twice and select "Save".

**Please make sure you remember this password.** It cannot be recovered if lost, and any locked notes will become permanently unreadable.

You only need to set up the password once. If you have already set it up on another device, there is no need to set it again: the information needed to unlock your notes is synced, so you can use the same password on every device.

## Locking and unlocking notes

On desktop, the note lock actions are in the "Note" menu. On mobile, they are in the menu of the note screen.

- **Lock this note** locks the current note, after asking first. Its body and attachments are encrypted straight away, and its note history is deleted.
- **Remove note lock** turns the note back into a normal note, after asking first.
- **Relock all notes** locks the session again (see below).

A locked note shows a padlock in the note list.

To lock or unlock many notes at once, open the menu of a notebook and select "Lock all notes" or "Remove lock from all notes". This also applies to the notebooks inside it. On desktop, you can also select several notes in the note list, right-click them and select "Lock these notes" or "Remove note lock from these notes". Joplin asks before changing them.

## Attachments

When you lock a note, the files of its attachments are encrypted too, and removing the lock decrypts them. With a large attachment this can take a moment, and a banner shows while it runs.

While the session is locked, a locked attachment shows as a placeholder. Selecting it asks for your password, and it then shows or opens as usual. On desktop, a locked attachment opens as a read-only copy: changes made to it in another app are not saved back to Joplin. The decrypted copies are removed when the session is locked again.

An attachment can be used by more than one note. If a note that is not locked also uses it, it stays unlocked when you lock the note, and Joplin tells you first. When you remove the lock from a note, its attachments are unlocked even if other locked notes use them, and Joplin asks first.

If an attachment's lock does not match its note, for example a locked attachment in a note that is not locked, a padlock shows under it in the note viewer, and a warning button shows next to the note title. Select the warning button to see what does not match. Select the padlock to lock or unlock the attachment so it matches its note. This changes the attachment in every note that uses it. The padlocks only show in the viewer, so switch the editor to view mode to use them.

The "Note attachments" screen shows a padlock next to locked attachments. Opening one while the session is locked asks for your password first.

## The note lock session

You do not need to enter your password for every locked note. When you open a locked note, Joplin asks for your password once, and all your locked notes can then be read until the session is locked again.

The session is locked again when you select "Relock all notes" or when you restart Joplin. In the "Note lock" section of the configuration screen, you can also enable "Auto relock when switching notes", so that the session locks again each time you leave a locked note.

## Re-encrypting locked notes

If a newer encryption method is officially announced, you can move your locked notes and their attachments to it. On desktop, open the "Note lock" section of the configuration screen and select "Re-encrypt locked notes" under "Encryption upgrade", then enter your password. All locked attachments must be downloaded first. Locked notes cannot be read while it runs, and it does not run at the same time as a sync, an export, a JEX or RAW import, or a bulk lock change.

## Changing or resetting the password

In the "Note lock" section of the configuration screen, select "Change note lock password" to change it. You will need to enter your current password. Your locked notes stay readable with the new password, and the change is synced to your other devices.

If you have forgotten your password, select "Forgot password?" to reset it. **Only do this if you have really lost the password.** A new password is created, and any notes and attachments that were locked with the old one become permanently unreadable.

## Syncing

Locked notes are synced like any other note, and their body and attachments stay encrypted on the sync target.

If note lock was set up separately on two devices before they were synced together, each device has its own key. In that case Joplin stops the sync instead of overwriting one of them, and asks you to migrate your locked notes to the synced key. You will be asked for the note lock password used on this device and the one used on the sync target.

## Note history

Locking a note deletes its existing [note history](https://github.com/laurent22/joplin/blob/dev/readme/apps/note_history.md). The history saved after that is kept encrypted too. To view a previous version of a locked note, unlock the session first.

## Shared notebooks

A locked note can be inside a [shared notebook](https://github.com/laurent22/joplin/blob/dev/readme/apps/share_notebook.md), but it is read-only there, so that it cannot be changed by mistake from a device or app that does not support note lock. To edit it, move it outside of the share. Locked attachments are not shared.

## Import and export

JEX and RAW exports keep your locked notes and attachments encrypted, and include what is needed to unlock them with your password. When you import such a backup in a profile that uses a different note lock password, you will be asked for the password of the backup, and the notes are locked again with your current password.

Other formats, such as Markdown, HTML and PDF, cannot keep a note encrypted. When locked notes are part of the export, Joplin asks whether to export them unprotected or to leave them out, and locked attachments follow the same choice. Otherwise, locked attachments are left out, and the export warnings name them.

## Limitations

- Only the body of a locked note and the files of its attachments are encrypted. The title, tags, notebook and other properties stay readable, so that the note can still be listed and organised. The name and type of an attachment stay readable too.
- Locked notes are not included in search results, and the text in locked images is not recognised or searched.
- Locked notes cannot be opened in an external editor, and editor plugins are turned off for them.
- The Data API, plugins and the terminal app cannot read or change the body of a locked note or the file of a locked attachment. When they list or load a locked note, they get a placeholder body instead. A locked attachment is treated as if it did not exist: loading it gives a "not found" error, and lists leave it out.
