/**
 * Deutsche Nachrichten — die Referenzsprache.
 *
 * Flache Schlüssel (`bereich.element`) halten die Typen einfach: `MessageKey`
 * ist `keyof typeof de`, und `messages.en.ts` muss exakt dieselben Schlüssel
 * mit `satisfies Record<MessageKey, string>` liefern. Fehlt ein Schlüssel,
 * schlägt der Typecheck fehl.
 *
 * Plural: Schlüssel mit `.one`/`.other` werden über `t('basis', { count })`
 * aufgelöst; die Basis selbst ist kein eigener Schlüssel.
 */
export const de = {
  'common.cancel': 'Abbrechen',
  'common.close': 'Schließen',
  'common.back': 'Zurück',
  'common.save': 'Speichern',
  'common.remove': 'Entfernen',
  'common.rename': 'Umbenennen',
  'common.retry': 'Erneut versuchen',
  'common.loading': 'Wird geladen …',
  'common.unknown': 'Unbekannt',
  'common.copy': 'Kopieren',
  'common.copied': 'Kopiert ✓',
  'common.download': 'Download',
  'common.preview': 'Vorschau',
  'common.previewClose': 'Vorschau schließen',
  'common.enabled': 'Aktiv',
  'common.disabled': 'Aus',
  'common.error': 'Fehler',
  'common.language': 'Sprache',
  'common.english': 'English',
  'common.german': 'Deutsch',

  'presence.online': 'Online',
  'presence.idle': 'Abwesend',
  'presence.dnd': 'Nicht stören',
  'presence.offline': 'Offline',

  'connection.idle': 'Verbindung wird aufgebaut …',
  'connection.connecting': 'Verbinde …',
  'connection.open': 'Live',
  'connection.reconnecting': 'Neuverbindung …',
  'connection.closed': 'Getrennt',

  'login.title': 'Willkommen zurück',
  'login.subtitle': 'Melde dich bei Nexus an.',
  'login.handle': 'Handle',
  'login.password': 'Passwort',
  'login.submit': 'Anmelden',
  'login.passkey': 'Mit Passkey anmelden',
  'login.mfa.prompt':
    'Zwei-Faktor aktiv. Gib den Code aus deiner Authenticator-App ein — oder einen deiner Recovery-Codes.',
  'login.mfa.code': 'Code',
  'login.mfa.placeholder': '123456 oder ABCD-EFGH',
  'login.mfa.submit': 'Bestätigen',
  'login.mfa.back': 'Zurück',
  'login.error.signIn': 'Anmeldung fehlgeschlagen.',
  'login.error.code': 'Code ist ungültig.',
  'login.error.passkey': 'Passkey-Anmeldung fehlgeschlagen.',
  'login.noAccount': 'Noch kein Konto?',
  'login.register': 'Registrieren',

  'register.title': 'Konto erstellen',
  'register.subtitle':
    'Wähle ein Passwort (mindestens {min} Zeichen). Passkeys kannst du später zusätzlich anlegen.',
  'register.handle': 'Handle',
  'register.displayName': 'Anzeigename',
  'register.email': 'E-Mail (optional)',
  'register.password': 'Passwort',
  'register.passwordHint': 'Mindestens {min} Zeichen. Wird für die Anmeldung benötigt.',
  'register.passwordTooShort': 'Passwort muss mindestens {min} Zeichen haben.',
  'register.submit': 'Registrieren',
  'register.haveAccount': 'Schon registriert?',
  'register.login': 'Anmelden',
  'register.error': 'Registrierung fehlgeschlagen.',

  'app.chat': 'Chat',
  'app.settings': 'Einstellungen',
  'app.signOut': 'Abmelden',
  'app.users': 'Nutzer',
  'app.calls': 'Anrufe',
  'app.conversations': 'Konversationen',
  'app.presenceLabel': 'Präsenzstatus',
  'app.searchAllTitle': 'Alle Chats durchsuchen (Strg/Cmd+Shift+F)',
  'app.searchAllAria': 'Alle Chats durchsuchen',
  'app.newConversation': 'Neue Konversation',
  'app.sidebarClose': 'Seitenleiste schließen',
  'app.sidebarOpen': 'Seitenleiste öffnen',
  'app.sidebarLabel': 'Seitenleiste',
  'app.closeNotice': 'Hinweis schließen',
  'app.closeError': 'Fehler schließen',
  'app.sendFailed': 'Senden fehlgeschlagen: {error}',
  'app.selectConversation.title': 'Wähle eine Konversation',
  'app.selectConversation.body':
    'Oder lege mit „+" eine neue DM oder Gruppe an. Alle Nachrichten sind Ende-zu-Ende-verschlüsselt.',
  'app.nexus': 'Nexus',

  'home.signedInAs': 'Angemeldet als',
  'home.yourStatus': 'Dein Status',
  'home.usersCount': 'Nutzer ({count})',
  'home.refresh': 'Aktualisieren',
  'home.empty.title': 'Noch keine weiteren Nutzer',
  'home.empty.body': 'Sobald sich jemand registriert, erscheint die Person hier live.',
  'home.footer': 'Nexus · Ende-zu-Ende-verschlüsselte Kommunikation',

  'settings.title': 'Einstellungen',
  'settings.subtitle': 'Sitzungen, Geräte und Sicherheit verwalten',
  'settings.loadError': 'Daten konnten nicht geladen werden.',
  'settings.actionError': 'Aktion fehlgeschlagen.',
  'settings.sessions.title': 'Aktive Sitzungen',
  'settings.sessions.description':
    'Jede Anmeldung ist eine eigene Sitzung. Beenden wirkt sofort — auch auf verbundene WebSockets.',
  'settings.sessions.empty': 'Keine aktiven Sitzungen geladen.',
  'settings.sessions.current': 'Diese Sitzung',
  'settings.sessions.unknownDevice': 'Unbekanntes Gerät',
  'settings.sessions.platformUnknown': 'unknown',
  'settings.sessions.started': 'gestartet {date}',
  'settings.sessions.lastUsed': 'zuletzt {date}',
  'settings.sessions.revoke': 'Beenden',
  'settings.sessions.noneOther': 'Keine weiteren Sitzungen aktiv.',
  'settings.sessions.otherCount.one':
    '{count} weitere Sitzung würde abgemeldet.',
  'settings.sessions.otherCount.other':
    '{count} weitere Sitzungen würden abgemeldet.',
  'settings.sessions.revokeOthers': 'Alle anderen Sitzungen abmelden',
  'settings.sessions.confirm':
    'Alle anderen Sitzungen ({count}) abmelden? Die aktuelle Sitzung bleibt angemeldet.',
  'settings.sessions.revoked.one':
    '{count} weitere Sitzung wurde abgemeldet. Diese Sitzung bleibt aktiv.',
  'settings.sessions.revoked.other':
    '{count} weitere Sitzungen wurden abgemeldet. Diese Sitzung bleibt aktiv.',
  'settings.devices.title': 'Geräte',
  'settings.devices.description':
    'Geräte bündeln Sitzungen. Ein widerrufenes Gerät muss sich neu anmelden; die lokale E2EE-Identität auf diesem Gerät bleibt davon unberührt.',
  'settings.devices.revoked': 'Widerrufen',
  'settings.devices.lastSeen': 'zuletzt aktiv {date}',
  'settings.devices.renamePrompt': 'Neuer Gerätename',
  'settings.devices.revoke': 'Widerrufen',
  'settings.totp.title': 'Zwei-Faktor-Authentifizierung (TOTP)',
  'settings.totp.description':
    'Sechsstellige Codes aus einer Authenticator-App plus Einmal-Recovery-Codes.',
  'settings.totp.active': 'Aktiv',
  'settings.totp.off': 'Aus',
  'settings.totp.recoveryNotice':
    'TOTP aktiviert. Bewahre diese Recovery-Codes sicher auf — sie werden nur jetzt angezeigt.',
  'settings.totp.understood': 'Verstanden',
  'settings.totp.scan':
    'Scanne den QR-Code (oder gib das Secret manuell ein) und bestätige mit dem aktuellen Code.',
  'settings.totp.qrAlt': 'TOTP-QR-Code',
  'settings.totp.secret': 'Secret',
  'settings.totp.code': 'Code',
  'settings.totp.enable': 'Aktivieren',
  'settings.totp.setup': 'TOTP einrichten',
  'settings.totp.disableLabel': 'Code zum Deaktivieren',
  'settings.totp.disable': 'TOTP deaktivieren',
  'settings.passkeys.title': 'Passkeys',
  'settings.passkeys.description':
    'Anmeldung per Fingerabdruck, Gesicht oder Sicherheitsschlüssel (WebAuthn) — auch ohne Passwort.',
  'settings.passkeys.empty': 'Noch keine Passkeys registriert.',
  'settings.passkeys.created': 'angelegt {date}',
  'settings.passkeys.fallbackName': 'Passkey',
  'settings.passkeys.remove': 'Entfernen',
  'settings.passkeys.add': 'Passkey hinzufügen',
  'settings.keys.title': 'Chat-Schlüssel',
  'settings.keys.description':
    'Ende-zu-Ende-Verschlüsselung. Schlüssel liegen verschlüsselt auf diesem Gerät.',
  'settings.keys.unlocked': 'Entsperrt',
  'settings.keys.locked': 'Gesperrt',
  'settings.keys.fingerprint': 'Fingerprint',
  'settings.keys.lock': 'Sperren',
  'settings.keys.lockHint':
    '„Sperren" verwirft die entsperrte Instanz im Speicher; IndexedDB bleibt verschlüsselt. Zum Entsperren die Passphrase erneut eingeben.',
  'settings.keys.dangerZone': 'Gefahrenzone',
  'settings.keys.dangerHint':
    'Löscht den lokalen verschlüsselten Schlüsselspeicher und den Salt auf diesem Gerät. Der bisherige Verlauf ist danach hier nicht mehr lesbar; Server-Ciphertext bleibt bestehen.',
  'settings.language.title': 'Sprache',
  'settings.language.description':
    'Sprache der Oberfläche. Die Auswahl wird auf diesem Gerät gespeichert.',

  'e2ee.orphan.title': 'Lokale Schlüssel aus abgebrochener Einrichtung',
  'e2ee.orphan.description':
    'Der lokale verschlüsselte Schlüsselspeicher existiert, aber der zugehörige Salt fehlt.',
  'e2ee.orphan.body':
    'Ein erneutes Einrichten mit einer neuen Passphrase ist nicht möglich, solange der alte Store existiert. Setze die lokalen E2EE-Daten zurück, um neu zu starten.',
  'e2ee.setup.title': 'Ende-zu-Ende-Verschlüsselung einrichten',
  'e2ee.unlock.title': 'Chat entsperren',
  'e2ee.setup.description':
    'Vergib eine Passphrase (min. {min} Zeichen). Sie verlässt nie dieses Gerät; ohne sie sind die Schlüssel nicht zu entsperren.',
  'e2ee.unlock.description':
    'Gib deine Passphrase ein, um die lokalen Schlüssel zu entschlüsseln.',
  'e2ee.existing.title': 'Bestehendes Gerät oder Backup?',
  'e2ee.existing.body':
    'Zuerst auf einem bereits entsperrten Gerät entsperren und unter Einstellungen → Sicherung einspielen. Ein Backup kann erst nach dem Entsperren eingespielt werden — hier auf diesem Gerät startest du sonst eine neue, eigene E2EE-Identität.',
  'e2ee.passphrase': 'Passphrase',
  'e2ee.confirm': 'Passphrase bestätigen',
  'e2ee.placeholderMin': 'Mindestens {min} Zeichen',
  'e2ee.confirmPlaceholder': 'Passphrase wiederholen',
  'e2ee.submit.setup': 'Einrichten',
  'e2ee.submit.unlock': 'Entsperren',
  'e2ee.pending.setup': 'Richte ein …',
  'e2ee.pending.unlock': 'Entsperre …',
  'e2ee.error.minLength': 'Passphrase muss mindestens {min} Zeichen haben.',
  'e2ee.error.mismatch': 'Passphrasen stimmen nicht überein.',
  'e2ee.error.unlock': 'Entsperren fehlgeschlagen.',
  'e2ee.error.wrongPassphrase': 'Passphrase falsch',
  'e2ee.error.orphanedStore':
    'Auf diesem Gerät liegen lokale Schlüssel aus einem nicht abgeschlossenen Einrichtungsversuch. Sie können nur mit der damals gewählten Passphrase entsperrt werden.',
  'e2ee.identityNotice':
    'Dieses Gerät erhält eine eigene E2EE-Identität. Bestehende Verläufe aus dem Browser werden nicht übernommen (Key-Backup/Transfer folgt).',
  'e2ee.footer':
    'Schlüssel bleiben verschlüsselt im Browser (IndexedDB); der Server erhält nie deine Passphrase.',
  'e2ee.footer.lock': '„Sperren" verwirft die Sitzung im Speicher.',

  'chat.empty.title': 'Noch keine Konversationen',
  'chat.empty.body': 'Lege mit „+" eine DM oder Gruppe an.',
  'chat.filter.placeholder': 'Konversationen filtern …',
  'chat.filter.aria': 'Konversationen nach Titel und letzter Nachricht filtern',
  'chat.filter.reset': 'Filter zurücksetzen',
  'chat.noHits.title': 'Keine Treffer',
  'chat.noHits.body': 'Keine Konversation passt zu „{query}".',
  'chat.members.one': '{count} Mitglied',
  'chat.members.other': '{count} Mitglieder',
  'chat.unread': '{count} ungelesen',
  'chat.group': 'Gruppe',
  'chat.conversation': 'Konversation',
  'chat.directMessage': 'Direktnachricht',
  'chat.message': 'Nachricht',
  'chat.attachment': '📎 Anhang',
  'chat.reaction': 'Reaktion',
  'chat.systemMessage': 'Systemnachricht',
  'chat.noMessages': 'Noch keine Nachrichten',
  'chat.e2eeTitle': 'Ende-zu-Ende-verschlüsselt',

  'chat.header.group': 'Gruppe · {count} Mitglieder',
  'chat.header.dm': 'Direktnachricht',
  'chat.header.e2ee': '🔒 E2EE',
  'chat.header.searchOpen': 'Nachrichtensuche schließen',
  'chat.header.search': 'Nachrichten durchsuchen',
  'chat.header.startCall': 'Sprachchat starten',
  'chat.header.safety': 'Safety Number',
  'chat.header.hideMembers': 'Mitglieder ausblenden',
  'chat.header.showMembers': 'Mitglieder anzeigen',
  'chat.header.membersToggle': 'Mitglieder ein-/ausblenden',
  'chat.header.rename': 'Titel ändern',
  'chat.header.renamePrompt': 'Neuer Titel',

  'chat.jump.originalMissing':
    'Die Originalnachricht ist nicht geladen. Lade ältere Nachrichten, um sie anzuzeigen.',
  'chat.jump.loading': 'Nachricht wird geladen …',
  'chat.jump.messageMissing':
    'Die Nachricht ist nicht geladen. Lade ältere Nachrichten, um sie anzuzeigen.',
  'chat.loadOlder': 'Ältere Nachrichten laden',
  'chat.messages.empty.title': 'Noch keine Nachrichten',
  'chat.messages.empty.body': 'Schreib die erste — sie ist Ende-zu-Ende-verschlüsselt.',
  'chat.newMessages': 'Neue Nachrichten',
  'chat.epoch.new': 'Neue Epoche – Sender Keys werden beim nächsten Senden neu ausgehandelt',
  'chat.catchUp.truncated': 'Weitere Nachrichten werden beim Öffnen geladen',
  'chat.error.upload':
    'Anhang-Upload fehlgeschlagen. Ist der Datei-Speicher (S3/SeaweedFS) konfiguriert?',
  'chat.error.loadMessages': 'Nachrichten konnten nicht geladen werden.',
  'chat.error.loadOlder': 'Ältere Nachrichten konnten nicht geladen werden.',
  'chat.announcement.newFrom': 'Neue Nachricht von {name}',
  'chat.receipt.read': 'gelesen',
  'chat.receipt.sent': 'gesendet',
  'chat.receipt.readBy': 'gelesen von {read}/{total}',
  'chat.jump.newMessages': 'Zu neuen Nachrichten',
  'chat.jump.bottom': 'Nach unten',

  'chat.message.undecryptable': '🔒 Nachricht kann nicht entschlüsselt werden',
  'chat.message.reason': 'Grund: {reason}',
  'chat.message.deleted': 'Nachricht gelöscht',
  'chat.message.attachment': '📎 Anhang',
  'chat.message.replyNotLoaded': '↩ Antwort auf eine nicht geladene Nachricht',
  'chat.message.jumpOriginal': 'Zur Originalnachricht springen',
  'chat.message.jumpOriginalAria': 'Zur Originalnachricht von {name} springen',
  'chat.message.originalNotLoadedAria':
    'Originalnachricht ist nicht geladen — Hinweis anzeigen',
  'chat.message.originalNotLoadedTitle': 'Originalnachricht ist nicht geladen',
  'chat.message.edited': '· bearbeitet',
  'chat.message.sending': '· wird gesendet …',
  'chat.message.reply': 'Antworten',
  'chat.message.replyAria': 'Auf Nachricht antworten',
  'chat.message.react': 'Reagieren',
  'chat.message.reactAria': 'Mit 👍 reagieren',
  'chat.message.edit': 'Bearbeiten',
  'chat.message.editAria': 'Nachricht bearbeiten',
  'chat.message.delete': 'Löschen',
  'chat.message.deleteAria': 'Nachricht löschen',
  'chat.message.notSent': 'Nicht gesendet',
  'chat.message.resend': 'Erneut senden',
  'chat.reaction.one': '{count} Person',
  'chat.reaction.other': '{count} Personen',
  'chat.reactionAria': '{emoji} Reaktion, {people}',
  'chat.reactionMine': ', von dir',
  'chat.reactWith': 'Mit {emoji} reagieren',

  'markdown.externalImage': 'Externes Bild',
  'markdown.openExternal': 'extern öffnen',
  'markdown.copyCode': 'Code kopieren',

  'composer.dropHint': 'Dateien hier ablegen, um sie anzuhängen',
  'composer.editing': 'Nachricht bearbeiten',
  'composer.cancelEdit': 'Bearbeiten abbrechen',
  'composer.reply': 'Antwort: {body}',
  'composer.cancelReply': 'Antwort abbrechen',
  'composer.stage.reading': 'Datei wird gelesen …',
  'composer.stage.encrypting': 'Datei wird verschlüsselt …',
  'composer.stage.uploading': 'Verschlüsselter Anhang wird hochgeladen …',
  'composer.stage.sending': 'Nachricht wird gesendet …',
  'composer.stage.done': 'Fertig',
  'composer.error.empty': 'Datei ist leer.',
  'composer.error.tooLarge': 'Datei ist zu groß (max. {size}).',
  'composer.error.blockedType':
    'Dieser Dateityp ist aus Sicherheitsgründen nicht erlaubt.',
  'composer.error.upload': 'Anhang-Upload fehlgeschlagen.',
  'composer.error.attachWhileEditing':
    'Anhänge sind während des Bearbeitens nicht möglich.',
  'composer.attach': 'Anhang hinzufügen',
  'composer.inputAria': 'Nachricht schreiben',
  'composer.placeholder':
    'Nachricht schreiben … (Enter sendet, Shift+Enter = Zeilenumbruch)',
  'composer.save': 'Speichern',
  'composer.send': 'Senden',

  'conversation.create.title': 'Neue Konversation',
  'conversation.create.dm': 'Direktnachricht',
  'conversation.create.group': 'Gruppe',
  'conversation.create.handle': 'Handle',
  'conversation.create.handles': 'Handles (komma-separiert)',
  'conversation.create.placeholderDm': '@alice',
  'conversation.create.placeholderGroup': '@alice, @bob, @carol',
  'conversation.create.titleLabel': 'Titel (optional)',
  'conversation.create.titlePlaceholder': 'z. B. Projektteam',
  'conversation.create.error.noHandle': 'Mindestens ein Handle angeben.',
  'conversation.create.error.dmMembers': 'Eine DM hat genau ein Mitglied.',
  'conversation.create.error.failed':
    'Konversation konnte nicht erstellt werden.',
  'conversation.create.submit': 'Erstellen',

  'safety.title': 'Safety Number',
  'safety.subtitle': 'Verschlüsselung verifizieren',
  'safety.hint':
    'Vergleiche die Nummer über einen zweiten Kanal (Telefon, persönlich) mit deinem Gegenüber. Stimmt sie überein, sind die Schlüssel authentisch.',
  'safety.loadError': 'Geräte konnten nicht geladen werden.',
  'safety.empty':
    'Noch keine Peer-Geräte mit Schlüsseln. Sobald jemand schreibt, erscheint hier eine Nummer.',
  'safety.noNumber': 'Noch keine Safety Number (keine Session).',

  'members.title': 'Mitglieder',
  'members.you': '(du)',
  'members.remove': 'Entfernen',
  'members.removeAria': '{name} entfernen',
  'members.addLabel': 'Mitglied hinzufügen',
  'members.add': 'Hinzufügen',
  'members.error.add': 'Mitglied konnte nicht hinzugefügt werden.',
  'members.error.remove': 'Mitglied konnte nicht entfernt werden.',

  'search.placeholder': 'Im Verlauf suchen …',
  'search.aria': 'Nachrichten im Verlauf durchsuchen',
  'search.count': '{current} von {total}',
  'search.noHits': '0 Treffer',
  'search.prev': 'Vorheriger Treffer',
  'search.prevTitle': 'Vorheriger Treffer (Shift+Enter)',
  'search.next': 'Nächster Treffer',
  'search.nextTitle': 'Nächster Treffer (Enter)',
  'search.close': 'Suche schließen',
  'search.closeTitle': 'Suche schließen (Esc)',

  'globalSearch.title': 'Alle Chats durchsuchen',
  'globalSearch.subtitle':
    'Nur auf diesem Gerät entschlüsselt · max. {max} Chats · keine Server-Suche',
  'globalSearch.placeholder': 'Text in allen Chats suchen …',
  'globalSearch.aria': 'Alle Chats durchsuchen',
  'globalSearch.submit': 'Suchen',
  'globalSearch.cancel': 'Abbrechen',
  'globalSearch.progressAria': 'Suchfortschritt',
  'globalSearch.status.running':
    'Suche läuft … {done}/{total} Chats · {scanned} Nachrichten geprüft',
  'globalSearch.status.cancelled':
    'Abgebrochen · {done}/{total} Chats geprüft',
  'globalSearch.status.done':
    '{hits} Treffer in {groups} · {scanned} Nachrichten geprüft',
  'globalSearch.groups.one': '{count} Chat',
  'globalSearch.groups.other': '{count} Chats',
  'globalSearch.status.failedChats': '{count} Chat nicht durchsuchbar',
  'globalSearch.status.failedChatsPlural': '{count} Chats nicht durchsuchbar',
  'globalSearch.status.idle':
    'Durchsucht die letzten Nachrichten deiner Chats lokal auf diesem Gerät.',
  'globalSearch.hint.title': 'Nachrichten in allen Chats finden',
  'globalSearch.hint.body':
    'Gesucht wird in den letzten Nachrichten der {max} aktivsten Chats (max. 2000 Nachrichten). Ein Tipp auf einen Treffer öffnet den Chat an der Nachricht.',
  'globalSearch.runningPlaceholder': 'Treffer erscheinen hier …',
  'globalSearch.noHits': 'Keine Treffer',
  'globalSearch.noHits.body':
    'Keine Nachricht enthält „{query}" in den durchsuchten Chats.',
  'globalSearch.groupAria': 'Treffer in {title}',
  'globalSearch.error': 'Suche fehlgeschlagen.',
  'globalSearch.notUnlocked': 'E2EE ist nicht entsperrt.',

  'typing.one': '{name} schreibt …',
  'typing.two': '{first} und {second} schreiben …',
  'typing.many': '{count} Personen schreiben …',

  'file.imageAlt': 'Bild: {name}',
  'file.imageZoom': 'Bild vergrößern: {name}',
  'file.openFullscreen': 'Vollbild öffnen',
  'file.loadingImage': 'Bildvorschau wird geladen …',
  'file.tooLargePreview':
    'Vorschau nur bis {size} — bitte herunterladen.',
  'file.textPreview': 'Textvorschau',
  'file.textPreviewAria': 'Textvorschau: {name}',
  'file.textPreviewClose': 'Textvorschau schließen',
  'file.loading': 'Wird geladen …',
  'file.close': 'Schließen',
  'file.imagePreviewAria': 'Bildvorschau: {name}',
  'file.imagePreviewClose': 'Bildvorschau schließen',
  'file.previewPdfAria': 'Vorschau von {name} in neuem Tab öffnen',
  'file.previewTextAria': 'Textvorschau von {name}',
  'file.downloadAria': '{name} herunterladen',
  'file.error.image': 'Bildvorschau fehlgeschlagen.',
  'file.error.download': 'Download fehlgeschlagen.',
  'file.error.pdf': 'PDF-Vorschau fehlgeschlagen.',
  'file.error.popup':
    'Neues Tab wurde vom Browser blockiert. Bitte Popups erlauben.',
  'file.error.text': 'Vorschau fehlgeschlagen.',
  'file.error.unavailable': 'Vorschau nicht verfügbar.',

  'backupReminder.title': 'Backup einrichten:',
  'backupReminder.body':
    'Sichere deine Chat-Schlüssel, damit du bei Gerätewechsel oder Verlust wieder an deine Verläufe kommst.',
  'backupReminder.link': 'Einstellungen → Sicherung',
  'backupReminder.dismiss': 'Backup-Erinnerung schließen',
  'backupReminder.dismissTitle': 'Nicht mehr anzeigen',

  'server.open': 'Server',
  'server.title': 'Server',
  'server.description': 'Verbinde diesen Client mit einem selbst gehosteten Nexus-Server.',
  'server.source.stored': 'Eigener Server',
  'server.source.build': 'Build-Default',
  'server.source.sameOrigin': 'Gleiche Origin',
  'server.current': 'Aktuell',
  'server.urlLabel': 'Server-URL',
  'server.urlHint': 'https://host oder https://host/api/v1 — http nur für localhost.',
  'server.test': 'Verbindung testen',
  'server.saveSettings': 'Server wechseln',
  'server.saveLogin': 'Speichern & neu laden',
  'server.reset': 'Zurücksetzen',
  'server.close': 'Schließen',
  'server.note':
    'Beim Wechsel wird die lokale Sitzung beendet. E2EE-Schlüssel und der lokale Schlüsselspeicher bleiben auf diesem Gerät erhalten.',
  'server.error.invalid':
    'Bitte eine gültige http(s)-URL angeben — z. B. https://nexus.example.com. http ist nur für localhost erlaubt.',
  'server.checking': 'Verbindung wird geprüft …',
  'server.success': 'Verbindung erfolgreich (HTTP {status}).',
  'server.httpError': 'Server antwortet mit HTTP {status}.',
  'server.unreachable': 'Server nicht erreichbar{detail}',
  'server.saved': 'Gespeichert. Client wird neu geladen …',
  'server.resetDone': 'Zurückgesetzt. Client wird neu geladen …',

  'serverLink.title': 'Server wechseln?',
  'serverLink.current': 'Aktuell',
  'serverLink.new': 'Neu',
  'serverLink.targetHost': 'Ziel-Host:',
  'serverLink.warning':
    'Die lokale Sitzung wird beendet. E2EE-Schlüssel bleiben lokal. Wechsle nur zu Servern, denen du vertraust.',
  'serverLink.cancel': 'Abbrechen',
  'serverLink.confirm': 'Wechseln',

  'notifications.title': 'Benachrichtigungen',
  'notifications.description':
    'Browser-Hinweise bei neuen Nachrichten und eingehenden Anrufen — nur wenn der Tab im Hintergrund ist.',
  'notifications.permission.granted': 'Erlaubt',
  'notifications.permission.denied': 'Blockiert',
  'notifications.permission.default': 'Nicht aktiviert',
  'notifications.permission.unsupported': 'Nicht unterstützt',
  'notifications.unsupported':
    'Dieser Browser unterstützt keine Web-Benachrichtigungen. Desktop-App und mobile Browser können das über die Systemeinstellungen regeln.',
  'notifications.denied':
    'Benachrichtigungen sind für diese Seite blockiert. Erlaube sie in den Website-Einstellungen des Browsers und lade die Seite neu.',
  'notifications.enable': 'Benachrichtigungen aktivieren',
  'notifications.enableHint': 'Der Browser fragt erst nach deinem Klick.',
  'notifications.enabled': 'Benachrichtigungen aktiviert',
  'notifications.enabledHint':
    'Abwählen pausiert alle Hinweise, ohne die Browser-Berechtigung zu entziehen.',
  'notifications.content': 'Nachrichtentext in Benachrichtigungen anzeigen',
  'notifications.contentHint':
    'Standardmäßig aus: Es erscheint nur „Neue Nachricht in …" — kein Inhalt auf dem Sperrbildschirm.',
  'notifications.message.title': 'Neue Nachricht in {title}',
  'notifications.call.title': 'Eingehender Anruf von {title}',

  'push.title': 'Benachrichtigungen auf dem Handy',
  'push.description':
    'Klingelt auch bei geschlossenem Tab oder gesperrtem Handy — der Server schickt eine Push-Nachricht an dieses Gerät.',
  'push.status.unsupported': 'Nicht unterstützt',
  'push.status.insecure': 'Nur über HTTPS',
  'push.status.denied': 'Berechtigung fehlt',
  'push.status.prompt': 'Nicht aktiviert',
  'push.status.active': 'Aktiv',
  'push.status.error': 'Fehler',
  'push.checking': 'Prüfe …',
  'push.unsupported':
    'Dieser Browser unterstützt keine Web-Push-Benachrichtigungen. Auf dem Handy hilft „Zum Home-Bildschirm hinzufügen" in einem aktuellen Browser; in der Desktop-App wird Push nicht benötigt.',
  'push.insecure':
    'Benachrichtigungen benötigen eine gesicherte Verbindung (HTTPS). Lade Nexus über die HTTPS-Adresse deines Servers.',
  'push.denied':
    'Benachrichtigungen sind für diese Seite blockiert. Erlaube sie in den Website-Einstellungen des Browsers und lade die Seite neu — danach erneut aktivieren.',
  'push.error.enable':
    'Push-Benachrichtigungen konnten nicht aktiviert werden.',
  'push.error.disable':
    'Push-Benachrichtigungen konnten nicht deaktiviert werden.',
  'push.registered': 'Dieses Gerät ist für Anruf-Benachrichtigungen registriert.',
  'push.disable': 'Deaktivieren',
  'push.enable': 'Auf diesem Gerät aktivieren',
  'push.enableHint':
    'Der Browser fragt erst nach deinem Klick nach der Berechtigung.',
  'push.retry': 'Erneut versuchen',
  'push.recheck': 'Status neu prüfen',

  'install.title': 'Nexus installieren',
  'install.body':
    'Als App öffnen — ohne Adressleiste, mit Benachrichtigungen.',
  'install.action': 'Installieren',
  'install.dismiss': 'Installationshinweis schließen',
  'install.dismissTitle': 'Nicht jetzt',

  'keyBackup.section': 'Sicherung & Geräte-Umzug',
  'keyBackup.description':
    'Verschlüsselte Sicherung des Verlaufs (Chats, Sitzungen, Sender-Keys) für ein neues Gerät. Die Datei bleibt lokal; es findet kein Upload statt.',
  'keyBackup.create': 'Sicherung erstellen',
  'keyBackup.passphrase': 'Backup-Passphrase',
  'keyBackup.confirm': 'Passphrase bestätigen',
  'keyBackup.independent':
    'Diese Passphrase ist unabhängig vom Login und nicht wiederherstellbar.',
  'keyBackup.createButton': 'Sicherung erstellen',
  'keyBackup.import': 'Sicherung einspielen',
  'keyBackup.file': 'Sicherungsdatei',
  'keyBackup.importButton': 'Sicherung einspielen',
  'keyBackup.result': '{imported} Einträge übernommen, {skipped} übersprungen',
  'keyBackup.resultHint': 'Seite neu laden, damit der Verlauf erscheint.',
  'keyBackup.reload': 'Neu laden',
  'keyBackup.error.mismatch': 'Passphrasen stimmen nicht überein.',
  'keyBackup.error.noFile': 'Bitte eine Sicherungsdatei auswählen.',
  'keyBackup.error.create': 'Sicherung konnte nicht erstellt werden.',
  'keyBackup.error.import': 'Sicherung konnte nicht eingespielt werden.',
  'keyBackup.notice.created': 'Sicherung heruntergeladen.',
  'keyBackup.error.readFile': 'Datei konnte nicht gelesen werden.',

  'keyTransfer.section': 'Geräte-Umzug per QR',
  'keyTransfer.description':
    'Übertragen wird nur die verschlüsselte Sicherung des Verlaufs. Das Geheimnis steckt im QR-Code/Code und wird nie an den Server gesendet. Die lokale Geräte-Identität des neuen Geräts bleibt unverändert.',
  'keyTransfer.hint':
    'Auf dem neuen Gerät zuerst die E2EE einrichten bzw. entsperren. Der Code ist einmalig gültig und läuft nach 10 Minuten ab.',
  'keyTransfer.send': 'Senden (dieses Gerät)',
  'keyTransfer.sendButton': 'Per QR auf neues Gerät übertragen',
  'keyTransfer.locked':
    'E2EE ist gesperrt — bitte zuerst oben unter „Chat-Schlüssel" entsperren.',
  'keyTransfer.code': 'Code zum Einfügen',
  'keyTransfer.codeExpires':
    'Einmalig gültig bis {date} · Ablauf nach 10 Minuten.',
  'keyTransfer.cancel': 'Abbrechen',
  'keyTransfer.receive': 'Empfangen (neues Gerät)',
  'keyTransfer.codeLabel': 'Transfer-Code',
  'keyTransfer.receiveLocked':
    'E2EE muss auf diesem Gerät zuerst entsperrt/eingerichtet sein, bevor die Sicherung eingespielt werden kann.',
  'keyTransfer.scan': 'QR scannen',
  'keyTransfer.result':
    '{imported} Einträge übernommen, {skipped} übersprungen',
  'keyTransfer.resultHint':
    'Seite neu laden, damit der übertragene Verlauf erscheint.',
  'keyTransfer.reload': 'Neu laden',
  'keyTransfer.receiveButton': 'Sicherung einspielen',
  'keyTransfer.qrAlt':
    'QR-Code für die verschlüsselte Schlüsselübertragung',
  'keyTransfer.cameraPreviewAria': 'Kamera-Vorschau zum QR-Code scannen',
  'keyTransfer.cameraHint': 'QR-Code in den Rahmen halten.',
  'keyTransfer.cameraClose': 'Kamera schließen',
  'keyTransfer.error.lockedSend':
    'E2EE ist auf diesem Gerät gesperrt. Bitte zuerst entsperren.',
  'keyTransfer.error.lockedReceive':
    'E2EE muss auf diesem Gerät zuerst entsperrt/eingerichtet sein.',
  'keyTransfer.error.tooLarge':
    'Die Sicherung ist für die Übertragung zu groß (maximal 2 MiB). Bitte die Sicherung stattdessen als Datei herunterladen.',
  'keyTransfer.error.aborted':
    'Der Code ist abgelaufen oder wurde bereits verwendet.',
  'keyTransfer.error.invalidCode':
    'Der Code ist ungültig. Format: nexus-transfer:<id>:<geheimnis> (32 Zeichen).',
  'keyTransfer.error.network':
    'Der Server ist nicht erreichbar. Bitte Verbindung prüfen und erneut versuchen.',
  'keyTransfer.error.scannerUnsupported':
    'QR-Scannen wird von diesem Browser nicht unterstützt. Bitte den Code einfügen.',
  'keyTransfer.error.tooMany':
    'Es sind bereits zu viele Übertragungen offen (maximal 3). Bitte zuerst eine andere abbrechen.',
  'keyTransfer.error.create': 'Übertragung konnte nicht erstellt werden.',
  'keyTransfer.error.abortedReceive':
    'Der Code ist abgelaufen oder wurde bereits verwendet. Bitte auf dem alten Gerät einen neuen Code erzeugen.',
  'keyTransfer.error.codeMismatch':
    'Der Code passt nicht zur Sicherung. Der Code ist verbraucht — bitte auf dem alten Gerät einen neuen erzeugen.',
  'keyTransfer.error.fetchedNotRestored':
    'Die Sicherung wurde abgerufen, konnte aber nicht eingespielt werden. Der Code ist verbraucht — bitte neu erzeugen.',
  'keyTransfer.error.fetch': 'Sicherung konnte nicht abgerufen werden.',
  'keyTransfer.error.cameraDenied':
    'Kamerazugriff wurde abgelehnt. Bitte den Code stattdessen einfügen.',
  'keyTransfer.error.cameraMissing':
    'Keine geeignete Kamera gefunden. Bitte den Code stattdessen einfügen.',
  'keyTransfer.error.cameraBusy':
    'Die Kamera wird bereits von einer anderen App verwendet.',
  'keyTransfer.error.camera':
    'Kamera konnte nicht gestartet werden.',

  'resetE2EE.confirmWord': 'ZURÜCKSETZEN',
  'resetE2EE.error': 'Zurücksetzen fehlgeschlagen.',
  'resetE2EE.action': 'Lokale E2EE-Daten zurücksetzen',
  'resetE2EE.warning':
    'Achtung: Die lokalen Schlüssel und der bisherige Verlauf auf diesem Gerät werden unwiderruflich unlesbar. Der Server behält nur Ciphertext.',
  'resetE2EE.loginRequired':
    'Nach dem Zurücksetzen ist eine erneute Anmeldung erforderlich.',
  'resetE2EE.confirmLabel': 'Zum Bestätigen „{word}" eingeben',
  'resetE2EE.submit': 'Endgültig zurücksetzen',

  'call.connected': 'Verbunden · {duration}',
  'call.ringing': 'Klingelt …',
  'call.connecting': 'Warte auf Verbindung',
  'call.error': 'Fehler',
  'call.sidebar': 'Sprachchat',
  'call.e2eeSframe': '🔒 E2EE (SFrame)',
  'call.e2eeIncomplete': '⚠ E2EE unvollständig',
  'call.e2eePartialWarning':
    'Mindestens ein Teilnehmer nutzt keine SFrame-Verschlüsselung.',
  'call.quality': 'Qualität: {quality}',
  'call.collapse': 'Call einklappen',
  'call.expand': 'Call vergrößern',
  'call.leave': 'Verlassen',
  'call.mute': 'Mikrofon stummschalten',
  'call.unmute': 'Mikrofon aktivieren',
  'call.participants': 'Teilnehmer ({count})',
  'call.speaking': 'spricht',
  'call.silent': 'still',
  'call.empty': 'Noch niemand im Raum.',
  'call.screenFrom': 'Bildschirm von {name}',
  'call.e2eeOn':
    'Medien sind Ende-zu-Ende-verschlüsselt (SFrame); der SFU sieht nur Chiffrat.',
  'call.e2eeTransport':
    'Medien sind transportverschlüsselt (DTLS-SRTP); SFrame-E2EE folgt.',
  'call.details': 'Details',
  'call.detailsBody':
    'Beim Screen-Share wird auch Systemaudio übertragen, sofern Browser und Betriebssystem es freigeben.',
  'call.networkHint': 'Handy-Anrufe nur im WLAN',
  'call.networkHintBody':
    'Sprachanrufe übertragen dauerhaft Daten. Im Mobilfunknetz kann das Datenvolumen belasten — im WLAN ist es stabiler und günstiger.',
  'call.diagnostics': 'Verbindung: {route}',
  'call.keyFingerprint': 'Key {fingerprint}',
  'call.keyFingerprintTitle': 'Call-Key-Fingerprint (SHA-256, 8 Hex)',
  'call.sframeActive': 'SFrame aktiv',
  'call.transportE2EE': 'Transport-E2EE',
  'call.micOn': '🎙️ Mikrofon an',
  'call.micOff': '🔇 Stumm',
  'call.shareText': '🖥️ Text',
  'call.shareMotion': '🎞️ Bewegung',
  'call.shareTextTitle': 'Bildschirm teilen (Text/Schärfe)',
  'call.shareMotionTitle': 'Bildschirm teilen (Bewegung/Framerate)',
  'call.shareStop': 'Teilen beenden',
  'call.micSelect': 'Mikrofon',
  'call.noMic': 'Kein Mikrofon gefunden',
  'call.refreshDevices': 'Geräteliste aktualisieren',
  'call.endAll': 'Für alle beenden',
  'call.endAllTitle':
    'Beendet den Anruf für alle Teilnehmer (nur Initiator)',
  'call.loadFailedTitle': 'Call-Ansicht konnte nicht geladen werden',
  'call.loadFailedBody':
    'Die Sprachverbindung läuft weiter. Du kannst sie hier beenden.',
  'call.end': 'Call beenden',
  'call.loading': 'Call wird geladen …',
  'call.incoming': 'Eingehender Anruf',
  'call.incomingAria': 'Eingehender Anruf',
  'call.remaining': 'Klingelt noch {seconds} s',
  'call.ringToneOn': 'Klingelton einschalten',
  'call.ringToneOff': 'Klingelton stummschalten',
  'call.accept': 'Annehmen',
  'call.busy': 'Besetzt',
  'call.decline': 'Ablehnen',
  'call.history.title': 'Anrufe',
  'call.history.subtitle':
    'Zuletzt {count} Anrufe · Klick öffnet die Konversation',
  'call.history.close': 'Anrufe schließen',
  'call.history.loading': 'Anrufe werden geladen …',
  'call.history.empty':
    'Noch keine Anrufe. Starte einen Anruf über den Hörer im Chat.',
  'call.history.loadMore': 'Mehr laden',
  'call.history.redial': 'Zurückrufen',
  'call.history.redialAria': '{name} zurückrufen',
  'call.history.unknownConversation': 'Unbekannte Konversation',
  'call.history.loadError': 'Anrufe konnten nicht geladen werden.',
  'call.history.loadMoreError':
    'Weitere Anrufe konnten nicht geladen werden.',
  'call.direction.incoming': 'Eingehend',
  'call.direction.outgoing': 'Ausgehend',
  'call.status.answered': 'Angenommen',
  'call.status.missed': 'Verpasst',
  'call.status.declined': 'Abgelehnt',
  'call.status.ringing': 'Klingelt',
  'call.status.ended': 'Beendet',
  'call.quality.excellent': 'Sehr gut',
  'call.quality.good': 'Gut',
  'call.quality.poor': 'Schwach',
  'call.quality.unknown': 'Unbekannt',
  'call.route.direct': 'Direkt',
  'call.route.relay': 'Relay/TURN',
  'call.route.unknown': 'Unbekannt',
  'call.rtt': '{ms} ms RTT',
  'call.rttUnknown': 'RTT —',
  'call.sframeFailed': 'SFrame-E2EE konnte nicht aktiviert werden',
  'call.error.serverUnreachable': 'Server nicht erreichbar.',
  'call.error.notMember': 'Du bist kein Mitglied dieser Konversation.',
  'call.error.unavailable': 'Anrufe sind auf diesem Server nicht verfügbar.',
  'call.error.notAvailable': 'Der Anruf ist nicht mehr verfügbar.',
  'call.error.serverClosed': 'Verbindung zum Sprachserver beendet.',
  'call.error.declineFailed': 'Anruf konnte nicht abgelehnt werden.',
  'call.error.keyNegotiation':
    'Callschlüssel konnte nicht ausgehandelt werden. Bitte erneut versuchen.',
  'call.error.keyDelivery':
    'Callschlüssel konnte nicht zugestellt werden. Bitte erneut versuchen.',
  'call.error.moduleLoad': 'Sprachmodul konnte nicht geladen werden. Bitte neu laden.',
  'call.error.startFailed': 'Anruf konnte nicht gestartet werden.',
  'call.error.acceptFailed': 'Anruf konnte nicht angenommen werden.',
  'call.notice.declined': 'Anruf abgelehnt.',
  'call.notice.missed': 'Anruf verpasst.',
  'call.notice.busy': 'Teilnehmer ist besetzt.',
  'call.notice.cancelled': 'Anruf abgebrochen.',
  'call.notice.ended': 'Anruf beendet.',
  'call.notice.alreadyRinging': 'In dieser Konversation klingelt oder läuft bereits ein Anruf.',
  'call.fallbackTitle': 'Anruf',

  'time.today': 'Heute',
  'time.yesterday': 'Gestern',
} as const;

export type MessageKey = keyof typeof de;

/** Basis-Schlüssel, zu denen `.one`/`.other` existieren (Plural). */
type PluralBase<K extends string> = K extends `${infer Base}.other` ? Base : never;
export type PluralKey = PluralBase<MessageKey>;

/** Alle gültigen Schlüssel für `t(...)`: normale und Plural-Basen. */
export type TranslationKey = MessageKey | PluralKey;

export type TranslationParams = Record<string, string | number>;

export type Messages = Record<MessageKey, string>;
