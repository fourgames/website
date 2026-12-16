"""Outreach: drafts, the sending rules and reading replies, with a fake mail server."""

from html import escape
import smtplib
import sqlite3
from datetime import datetime
from email.message import EmailMessage
from zoneinfo import ZoneInfo

import pytest

from creators import notes, outreach
from creators.db import Store
from creators.send import Sender, Settings, build, own_words

from .test_creators import steam_db  # noqa: F401 - the fixture

STOCKHOLM = ZoneInfo("Europe/Stockholm")
# Tuesday 2026-11-10 10:00 in Stockholm: a sending hour on a weekday.
NOW = datetime(2026, 11, 10, 10, tzinfo=STOCKHOLM).timestamp()


@pytest.fixture
def store(tmp_path):
    s = outreach.open_store(str(tmp_path / "c.db"))
    rows = [("UCa", "Alpha Plays", '["alpha@mail.com"]'), ("UCb", "Beta", "[]"), ("UCc", "Gamma", '["shared@mail.com"]'),
            ("UCd", "Delta", '["shared@mail.com"]'), ("UCe", "Eps", "[]"), ("UCz", "Zeta", '["zeta@mail.com"]')]
    for cid, title, emails in rows:
        s.db.execute("INSERT INTO youtube_channels (channel_id, title, emails, first_seen) VALUES (?, ?, ?, 0)", (cid, title, emails))
    s.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, found_at) VALUES ('v1', 99, 'UCa', 0)")
    s.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, found_at) VALUES ('v2', 5, 'UCa', 0)")
    # A template that says "I saw your {their_game} video" only goes to someone we know covered a game,
    # so everyone meant to receive one here has a video; UCz above is the one who hasn't.
    s.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, found_at) VALUES ('v3', 5, 'UCc', 0)")
    s.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, found_at) VALUES ('v4', 5, 'UCd', 0)")
    s.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, found_at) VALUES ('v5', 99, 'UCe', 0)")
    s.db.execute("INSERT INTO channel_links VALUES ('UCe', 'https://e.com', 'about')")
    s.db.execute("INSERT INTO sites VALUES ('https://e.com', 0, 'ok', '[\"eps@e.com\"]')")
    s.db.execute("INSERT INTO press (key, name, url, kind, email, added_at, updated_at) VALUES "
                 "('site.jp', 'Site JP', 'https://site.jp', 'press', 'News@Site.jp', 0, 0)")
    s.db.commit()
    yield s
    s.close()


SPEC = {"appid": 1, "game": "Pomo Valley", "audience": "creators", "from_name": "Danny from Pomo Valley",
        "from_email": "pomovalley@fourgames.se", "subject": "{game} for {name}?",
        "body": "Hi {name},\nI saw your {their_game} video. {game}: {steam} {press}\nDanny", "daily_limit": 10,
        "recipients": ["UCa", "UCb", "UCc", "UCd", "UCe", "UCnope"]}
GAMES = {1: "Pomo Valley", 99: "Our Old Game", 5: "Other Game"}


def make(store, spec=SPEC, now=NOW):
    out = outreach.create_campaign(store, dict(spec), GAMES, own={1, 99}, now=now)
    # Already previewed: the owner's copy is sent before the first creator email (send.py's gate), and
    # these tests are about what happens after that.
    store.db.execute("UPDATE outreach_campaigns SET preview_at = 1 WHERE id = ?", (out["id"],))
    store.db.commit()
    return out


def test_draft_fills_in_each_message_and_skips_the_unusable(store):
    out = make(store)
    assert out["counts"] == {"queued": 3} and out["campaign"]["status"] == "draft"
    assert out["skipped"] == {"no email": 2, "listed twice": 1}
    msgs = {m["target_id"]: m for m in outreach.messages(store, out["id"])}
    assert set(msgs) == {"UCa", "UCc", "UCe"} and msgs["UCe"]["email"] == "eps@e.com"
    a = msgs["UCa"]
    assert a["subject"] == "Pomo Valley for Alpha Plays?"
    assert "I saw your Our Old Game video" in a["body"]  # ours first
    assert "https://press.fourgames.se/pomo-valley" in a["body"]
    # Nothing is appended after the sign-off: no opt-out sentence by default, so the body is the body
    # that was written. The way to say no is the List-Unsubscribe header (asserted further down).
    assert "https://store.steampowered.com/app/1/" in a["body"] and a["body"].rstrip().endswith("Danny")
    assert outreach.SUGGESTED_OPT_OUT not in a["body"] and "unsubscribe" not in a["body"].lower()
    with pytest.raises(outreach.OutreachError):
        make(store, {**SPEC, "from_email": "nope"})
    with pytest.raises(outreach.OutreachError):
        make(store, {**SPEC, "recipients": []})



def test_no_game_of_theirs_to_name_is_skipped(store):
    # UCz has an email but no video of a game we know: "I saw your  video" must not go out to them.
    out = make(store, {**SPEC, "recipients": ["UCa", "UCz"]})
    assert out["skipped"] == {"no game of theirs to name": 1}
    assert [m["target_id"] for m in outreach.messages(store, out["id"])] == ["UCa"]
    # Without {their_game} in the text there is nothing to fill, so they get one.
    plain = make(store, {**SPEC, "body": "Hi {name},\n{game}: {steam}\nDanny", "recipients": ["UCz"]})
    assert plain["skipped"] == {} and [m["target_id"] for m in outreach.messages(store, plain["id"])] == ["UCz"]

def test_never_twice_and_never_after_an_opt_out(store):
    make(store)
    again = make(store, {**SPEC, "recipients": ["UCa"]})
    assert again["counts"] == {} and again["skipped"] == {"contacted recently": 1}
    outreach.suppress(store, "eps@e.com", "opted_out", NOW)
    assert outreach.blocked(store, "eps@e.com", NOW) == "opted_out"
    press = make(store, {**SPEC, "audience": "press", "recipients": ["site.jp"], "body": "Hello {name} team"})
    assert outreach.messages(store, press["id"])[0]["email"] == "news@site.jp"


class FakeSMTP:
    def __init__(self, refuse=()):
        self.sent, self.refuse = [], set(refuse)

    def send_message(self, mail):
        to = str(mail["To"])
        if any(r in to for r in self.refuse):
            raise smtplib.SMTPRecipientsRefused({to: (550, b"no such user")})
        self.sent.append(mail)

    def quit(self):
        pass


def sender(store, smtp, now=NOW, imap=None, **kw):
    settings = Settings(user="danny@fourgames.se", password="x", daily_max=kw.pop("daily_max", 40), pause=(0, 0),
                        preview_to=kw.pop("preview_to", ""))
    return Sender(settings, store, smtp_factory=lambda: smtp, imap_factory=imap, clock=lambda: now, sleep=lambda s: None)


def test_nothing_goes_before_approval_and_then_slowly(store):
    out = make(store)
    smtp = FakeSMTP()
    assert sender(store, smtp).send_due() == {"sent": 0, "failed": 0}  # still a draft
    outreach.set_status(store, out["id"], "approved", NOW)
    first = sender(store, smtp, daily_max=4).send_due()
    assert first["sent"] == 1  # 4 a day spread over the day's remaining runs
    mail = smtp.sent[0]
    assert str(mail["From"]) == "Danny from Pomo Valley <pomovalley@fourgames.se>"
    assert str(mail["List-Unsubscribe"]) == "<mailto:pomovalley@fourgames.se?subject=unsubscribe>"
    # A campaign can leave the header off (unsub=0): then replying is the only way out, and the IMAP
    # side still honours it. Nothing else about the message changes.
    camp = dict(outreach.summary(store, out["id"])["campaign"])
    one = dict(outreach.messages(store, out["id"])[0])
    assert build(one, camp, NOW)["List-Unsubscribe"] is not None  # on by default
    bare = build(one, {**camp, "unsub": 0}, NOW)
    assert bare["List-Unsubscribe"] is None and str(bare["Subject"]) == one["subject"]
    rest = sender(store, smtp, daily_max=40).send_due()
    assert rest["sent"] == 2 and outreach.summary(store, out["id"])["campaign"]["status"] == "done"
    night = datetime(2026, 11, 10, 22, tzinfo=STOCKHOLM).timestamp()
    saturday = datetime(2026, 11, 14, 10, tzinfo=STOCKHOLM).timestamp()
    s2 = make(store, {**SPEC, "recipients": ["UCb"]})  # no usable recipient: nothing queued anyway
    assert not sender(store, smtp, night).in_hours() and not sender(store, smtp, saturday).in_hours()
    assert s2["counts"] == {}


def test_refused_recipient_and_opt_out_before_sending(store):
    out = make(store)
    outreach.set_status(store, out["id"], "approved", NOW)
    outreach.suppress(store, "eps@e.com", "opted_out", NOW)  # after the draft: skipped, not sent
    smtp = FakeSMTP(refuse={"shared@mail.com"})
    result = sender(store, smtp).send_due()
    assert result == {"sent": 1, "failed": 1}
    statuses = {m["target_id"]: m["status"] for m in outreach.messages(store, out["id"])}
    assert statuses == {"UCa": "sent", "UCc": "failed", "UCe": "skipped"}


def test_replies_opt_outs_and_bounces(store):
    out = make(store)
    outreach.set_status(store, out["id"], "approved", NOW)
    smtp = FakeSMTP()
    sender(store, smtp).send_due()
    sender(store, smtp).send_due()  # the drip sends a couple per run
    assert len(smtp.sent) == 3
    by = {str(m["To"]).split("<")[-1].rstrip(">"): m for m in smtp.sent}
    s = sender(store, smtp)

    def mail(frm, body, refs=None, subject="Re: hi", ctype=None):
        m = EmailMessage()
        m["From"], m["Subject"] = frm, subject
        if refs:
            m["In-Reply-To"] = refs
        m.set_content(body)
        return m

    assert s.handle(mail("Alpha <alpha@mail.com>", "Sounds fun, send a key!\n\nOn Tue Danny wrote:\n> no", by["alpha@mail.com"]["Message-ID"])) == "replied"
    assert s.handle(mail("x@other.com", "No thanks.\n> Hi Gamma", by["shared@mail.com"]["Message-ID"])) == "opted_out"
    assert outreach.blocked(store, "shared@mail.com", NOW) == "opted_out"
    assert s.handle(mail("MAILER-DAEMON@strato.de", "Delivery failed for eps@e.com: user unknown")) == "bounced"
    assert outreach.blocked(store, "eps@e.com", NOW) == "bounced"
    assert s.handle(mail("random@x.com", "hello")) is None
    statuses = {m["email"]: m["status"] for m in outreach.messages(store, out["id"])}
    assert statuses == {"alpha@mail.com": "replied", "shared@mail.com": "opted_out", "eps@e.com": "bounced"}


def test_own_words_cuts_the_quote():
    assert own_words("Sure!\n\nOn Mon, 9 Nov 2026 Danny <d@x.se> wrote:\n> Not interested? reply no") == "Sure!"
    assert own_words("> quoted only") == ""


def test_status_changes(store):
    out = make(store)
    with pytest.raises(outreach.OutreachError):
        outreach.set_status(store, out["id"], "paused", NOW)  # a draft can't be paused
    outreach.set_status(store, out["id"], "approved", NOW)
    with pytest.raises(outreach.OutreachError):
        outreach.set_status(store, out["id"], "deleted", NOW)  # only drafts can be deleted
    msg = outreach.messages(store, out["id"])[0]
    outreach.skip_message(store, msg["id"])
    assert outreach.summary(store, out["id"])["counts"]["skipped"] == 1
    assert Settings.from_env({"SEND_HOURS": "8-20", "DAILY_MAX": "25"}).hours == (8, 20)
    with pytest.raises(ValueError):
        Settings.from_env({"SEND_HOURS": "20-8"})


def test_plain_text_by_default(store):
    out = make(store)
    outreach.set_status(store, out["id"], "approved", NOW)
    smtp = FakeSMTP()
    sender(store, smtp).send_due()
    assert not smtp.sent[0].is_multipart() and smtp.sent[0].get_content_type() == "text/plain"


def test_designed_email(store):
    out = make(store, {**SPEC, "gif": True})
    outreach.set_status(store, out["id"], "approved", NOW)
    smtp = FakeSMTP()
    sender(store, smtp).send_due()
    mail = smtp.sent[0]
    assert mail.is_multipart() and mail.get_body(("plain",)) and mail.get_body(("html",))
    html = mail.get_body(("html",)).get_content()
    assert "https://store.steampowered.com/app/1/" in html and "header.jpg" in html
    # The HTML version is the same words as the plain text, escaped, with nothing added: no opt-out
    # footer (the header carries that) and no script.
    assert escape("Pomo Valley") in html and "<script" not in html
    assert outreach.SUGGESTED_OPT_OUT not in html and escape(outreach.SUGGESTED_OPT_OUT) not in html
    designed = outreach.html_body("Hi A,\n\nSteam: https://store.steampowered.com/app/9/\n\nKey: https://discord.gg/x\n\nBest,\nDanny\nFour Games\n\n--\nreply no",
                                  image="https://x/y.gif", steam="https://store.steampowered.com/app/9/", from_name="D")
    assert designed.index("https://x/y.gif") < designed.index("Key:")  # the GIF after the second paragraph
    assert '<a href="https://discord.gg/x">' in designed and "Danny<br>Four Games" in designed
    assert outreach.image_for("Some Game", 7, {"some-game"}).endswith("/images/outreach/some-game.gif")
    assert outreach.image_for("Other", 7, set()).endswith("/apps/7/header.jpg")


def test_what_counts_as_no():
    from creators.send import OPT_OUT
    for text in ("no", "No.", "nope!", "No thanks, not my genre", "Not interested", "Please remove me", "unsubscribe",
                 "Please don't email me again", "No more emails please", "I'd rather not, thanks"):
        assert OPT_OUT.search(text), text
    for text in ("No problem, send me a key!", "Nope, I'd love to try it", "Sounds fun", "Now that looks cool"):
        assert not OPT_OUT.search(text), text


def test_pitch_comes_from_the_store_text_and_is_refused_when_missing(store, steam_db):  # noqa: F811
    """{pitch} is the game's own Steam short description, so the template holds no bracket for a human
    to fill in. With nothing to fill it from, the draft is refused rather than sent with a gap."""
    db = sqlite3.connect(steam_db)
    long_one = "A paragraph. " + "Then much more about it, at length. " * 12
    db.execute("UPDATE apps SET short_description = ? WHERE appid = 1", ("Grow a valley. Nothing can die.",))
    db.execute("UPDATE apps SET short_description = ? WHERE appid = 2", (long_one,))
    db.commit()
    db.close()
    assert outreach.pitch_for(steam_db, 1) == "Grow a valley. Nothing can die."
    assert outreach.pitch_for(steam_db, 2) == "A paragraph."  # too long for a pitch: first sentence
    assert outreach.pitch_for(steam_db, 3) == "" and outreach.pitch_for(None, 1) == ""
    with pytest.raises(outreach.OutreachError):  # no description for the game, so no silent gap
        make(store, {**SPEC, "body": SPEC["body"].replace("{game}:", "{game}: {pitch}")})


def test_opt_out_line_only_when_a_campaign_asks_for_one():
    written = "Hi A,\n\nAbout the game.\n\nThanks for reading,\nDanny"
    assert outreach.with_opt_out(written) == written  # the default: no line, body untouched
    line = outreach.SUGGESTED_OPT_OUT
    body = outreach.with_opt_out(written, line)
    assert body.endswith(line + "\n\nThanks for reading,\nDanny")  # above the sign-off, not under it
    assert outreach.with_opt_out(body, line) == body  # not twice
    assert outreach.with_opt_out("One line only", line).endswith(line)


def test_safety_brake(store):
    for i in range(12):
        store.db.execute("INSERT INTO youtube_channels (channel_id, title, emails, first_seen) VALUES (?, ?, ?, 0)",
                         (f"UCx{i}", f"X{i}", f'["x{i}@mail.com"]'))
        store.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, found_at) VALUES (?, 5, ?, 0)",
                         (f"vx{i}", f"UCx{i}"))  # SPEC's body names a game of theirs, so they need one
    store.db.commit()
    out = make(store, {**SPEC, "recipients": [f"UCx{i}" for i in range(12)]})
    outreach.set_status(store, out["id"], "approved", NOW)
    ids = [m["id"] for m in outreach.messages(store, out["id"])]
    sent = lambda n, at: store.db.executemany("UPDATE outreach_messages SET status = 'sent', sent_at = ? WHERE id = ?",
                                              [(at, i) for i in ids[:n]])
    sent(9, NOW)
    store.db.execute("UPDATE outreach_messages SET status = 'bounced' WHERE id = ?", (ids[0],))
    store.db.commit()
    assert outreach.apply_brake(store, NOW) == []  # under 10 sent: too few to judge
    sent(10, NOW)
    store.db.execute("UPDATE outreach_messages SET status = 'bounced' WHERE id IN (?, ?)", (ids[0], ids[1]))
    store.db.commit()
    paused = outreach.apply_brake(store, NOW)
    c = outreach.summary(store, out["id"])["campaign"]
    assert len(paused) == 1 and c["status"] == "paused" and "2 of 10 emails bounced" in c["paused_reason"]
    assert sender(store, FakeSMTP()).send_due()["sent"] == 0  # paused: nothing goes out
    outreach.set_status(store, out["id"], "approved", NOW + 60)  # resumed: the brake counts afresh
    c = outreach.summary(store, out["id"])["campaign"]
    assert c["paused_reason"] is None and outreach.apply_brake(store, NOW + 120) == []


def test_dmarc_reports(store, tmp_path):
    import gzip as gz
    from email.message import EmailMessage
    from creators import dmarc
    xml = b"""<?xml version="1.0"?><feedback><report_metadata><org_name>google.com</org_name><report_id>123</report_id>
      <date_range><begin>1794000000</begin><end>1794086399</end></date_range></report_metadata>
      <record><row><source_ip>81.169.146.161</source_ip><count>14</count><policy_evaluated><disposition>none</disposition>
      <dkim>pass</dkim><spf>pass</spf></policy_evaluated></row></record>
      <record><row><source_ip>6.6.6.6</source_ip><count>2</count><policy_evaluated><disposition>reject</disposition>
      <dkim>fail</dkim><spf>fail</spf></policy_evaluated></row></record></feedback>"""
    m = EmailMessage()
    m["From"], m["To"], m["Subject"] = "noreply-dmarc-support@google.com", "dmarc@fourgames.se", "Report domain: fourgames.se"
    m.set_content("report attached")
    m.add_attachment(gz.compress(xml), maintype="application", subtype="gzip", filename="google.com!fourgames.se!1!2.xml.gz")
    s = sender(store, FakeSMTP())
    assert s.dmarc_report(m)
    assert s.dmarc_report(m)  # the same report twice: saved once
    other = EmailMessage(); other["To"] = "danny@fourgames.se"; other.set_content("hi")
    assert not s.dmarc_report(other)  # only mail to dmarc@ is touched
    sm = dmarc.summary(store, 1794100000)
    assert sm["by"] == [{"org": "google.com", "messages": 16, "passed": 14, "reports": 1, "last": 1794086399}]
    assert sm["failed_from"] == {"6.6.6.6": 2} and outreach.overview(store)["dmarc"]["ever"] == 1


def test_each_person_gets_their_language(store):
    store.db.execute("UPDATE youtube_channels SET language = 'de' WHERE channel_id = 'UCa'")
    store.db.execute("UPDATE youtube_channels SET language = 'ja-JP' WHERE channel_id = 'UCc'")
    store.db.commit()
    de = {"subject": "{game} für {name}?", "body": "Hallo {name},\nich habe dein {their_game}-Video gesehen. {game}: {steam} {press}\nDanny",
          "opt_out": "Wenn du solche E-Mails nicht willst, sag es einfach.", "game": "Pomo-Tal", "steam_l": "german"}
    out = make(store, {**SPEC, "body": SPEC["body"].replace("{steam}", "{steam} {press}"), "translations": {"de": de}})
    msgs = {m["target_id"]: m for m in outreach.messages(store, out["id"])}
    assert msgs["UCa"]["language"] == "de" and msgs["UCa"]["subject"] == "Pomo-Tal für Alpha Plays?"
    assert "https://store.steampowered.com/app/1/" in msgs["UCa"]["body"] and "?l=" not in msgs["UCa"]["body"]
    assert msgs["UCa"]["body"].startswith("Hallo Alpha Plays") and "Wenn du solche E-Mails" in msgs["UCa"]["body"]
    # German asked for a line, so German gets it; English asked for none, so English has none.
    assert msgs["UCc"]["language"] == "en"  # no Japanese translation: English
    assert "sag es einfach" not in msgs["UCc"]["body"] and outreach.SUGGESTED_OPT_OUT not in msgs["UCc"]["body"]
    with pytest.raises(outreach.OutreachError):  # a translation that drops a placeholder or link is refused
        make(store, {**SPEC, "recipients": ["UCb"], "translations": {"de": {**de, "body": "Hallo {name}"}}})


def test_no_in_other_languages():
    from creators.send import OPT_OUT
    for text in ("Nein danke", "non merci", "No, gracias", "Não, obrigado", "Нет, спасибо", "興味がありません", "Nej tack"):
        assert OPT_OUT.search(text), text
    for text in ("Ja gerne!", "Oui, avec plaisir", "Sí, mándame una key", "はい、ぜひ"):
        assert not OPT_OUT.search(text), text


def test_first_name_only_when_sure():
    assert outreach.name_from_email("mark.jensen@gmail.com") == "Mark"
    assert outreach.name_from_email("mark_jensen@outlook.com") == "Mark"
    assert outreach.name_from_email("mark@gmail.com") is None              # one word: could be a nickname
    assert outreach.name_from_email("mark.jensen@agency.com") is None      # company domain: maybe a manager
    assert outreach.name_from_email("bob.gaming@gmail.com") is None
    assert outreach.name_from_email("business.splattercat@gmail.com") is None
    assert outreach.name_from_email("mark.jensen99@gmail.com") is None
    assert outreach.name_from_display("Mark Jensen") == "Mark"
    assert outreach.name_from_display("MARK JENSEN") == "Mark"
    assert outreach.name_from_display('"Jean-Luc Picard"') == "Jean-Luc"
    assert outreach.name_from_display("Splattercat") is None
    assert outreach.name_from_display("Bob Gaming") is None
    assert outreach.name_from_display("Bob 2") is None


def test_greeting_uses_a_sure_first_name_else_the_channel(store):
    store.db.execute("INSERT INTO youtube_channels (channel_id, title, emails, first_seen) VALUES "
                     "('UCf', 'Foxy Plays', '[\"mark.jensen@gmail.com\"]', 0)")
    store.db.execute("INSERT INTO youtube_videos (video_id, appid, channel_id, found_at) VALUES ('vf', 5, 'UCf', 0)")
    store.db.commit()
    outreach.save_name(store, "alpha@mail.com", "Anna", "reply", NOW)
    out = make(store, {**SPEC, "recipients": ["UCa", "UCc", "UCf"]})
    names = {m["target_id"]: m["body"].splitlines()[0] for m in outreach.messages(store, out["id"])}
    assert names == {"UCa": "Hi Anna,", "UCc": "Hi Gamma,", "UCf": "Hi Mark,"}
    press = make(store, {**SPEC, "audience": "press", "recipients": ["site.jp"], "body": "Hello {name} team"})
    assert outreach.messages(store, press["id"])[0]["body"].startswith("Hello Site JP team")
    outreach.save_name(store, "alpha@mail.com", "Ann", "manual", NOW)
    outreach.save_name(store, "alpha@mail.com", "Anna", "reply", NOW)    # a guess never replaces a manual name
    assert outreach.first_name(store, "alpha@mail.com") == ("Ann", "manual")


def test_a_reply_teaches_us_their_name_from_the_same_address_only(store):
    out = make(store)
    outreach.set_status(store, out["id"], "approved", NOW)
    smtp = FakeSMTP()
    sender(store, smtp).send_due()
    sender(store, smtp).send_due()
    by = {str(m["To"]).split("<")[-1].rstrip(">"): m for m in smtp.sent}
    s = sender(store, smtp)

    def reply(frm, to):
        m = EmailMessage()
        m["From"], m["Subject"], m["In-Reply-To"] = frm, "Re: hi", by[to]["Message-ID"]
        m.set_content("Sounds fun!")
        return m

    assert s.handle(reply("Anna Berg <alpha@mail.com>", "alpha@mail.com")) == "replied"
    assert outreach.first_name(store, "alpha@mail.com") == ("Anna", "reply")
    assert s.handle(reply("Tom Manager <tom@agency.com>", "shared@mail.com")) == "replied"
    assert outreach.first_name(store, "shared@mail.com") is None


def test_disclosure_only_for_channels_that_ask(tmp_path):
    """The generative-AI line reaches the channels whose note asks about it, and nobody else.

    Three of the 347 vetted for Deadstop refuse games made with generative AI and one blacklists
    developers who hide it; for everyone else an unasked-for paragraph about AI is noise in a mail
    meant to read like one person writing to one person. An empty field must also leave no gap.
    """
    store = Store(str(tmp_path / "c.db"))
    store.db.executescript(notes.SCHEMA)
    notes.put(store, "UCbans", "DO NOT CONTACT ME IF YOUR GAME WAS MADE WITH GENERATIVE AI")
    notes.put(store, "UCfine", "Send one email with the Steam key included, no embargoes.")

    assert outreach.AI_NOTE.search(outreach.note_for(store, "UCbans"))
    assert not outreach.AI_NOTE.search(outreach.note_for(store, "UCfine"))
    assert outreach.note_for(store, "UCunknown") == ""   # no row is simply no note

    body = "Hi {name},\n\nI made {game}.\n\n{disclosure}\n\nSteam: {steam}\n\nThanks"
    asked = outreach.render(body, {"name": "A", "game": "G", "steam": "s", "disclosure": outreach.AI_DISCLOSURE})
    quiet = outreach.render(body, {"name": "A", "game": "G", "steam": "s", "disclosure": ""})
    assert "localize the game" in asked
    assert "localize" not in quiet
    assert "\n\n\n" not in quiet and "\n\n\n" not in asked   # the empty field leaves no blank gap
    # never claims a human read it: a judge model checking a translator model is still AI
    assert "human-reviewed" not in outreach.AI_DISCLOSURE.lower()
    store.close()


def test_a_ratings_board_is_never_a_contact(tmp_path):
    """A creator links to USK or PEGI to show a rating, the crawler follows it, and the board's own
    address comes back looking like theirs. For Square Enix DE and Square Enix France it was the
    address we would have sent to, so the pitch would have reached the German ratings authority.
    Unless the channel is the board itself, where the address is exactly right.
    """
    from creators import quality
    assert quality.not_a_contact("x@usk.de", "A Publisher")
    assert quality.not_a_contact("x@pegi.info", "Some Channel")
    assert quality.not_a_contact("x@esrb.org", "Some Creator")
    assert not quality.not_a_contact("x@usk.de", "USK")              # the board's own channel
    assert not quality.not_a_contact("x@usk.de", "USK.de Offiziell")
    assert not quality.not_a_contact("x@someagency.example", "Some Channel")  # an agency is not this
    assert not quality.not_a_contact("a@gmail.com", "Anyone")

    # and it is gone before anything is graded, so it can never be picked
    store = Store(str(tmp_path / "c.db"))
    store.db.execute("""INSERT INTO youtube_channels (channel_id, title, emails, first_seen)
                        VALUES ('UCsq', 'A Publisher', ?, 0)""", ('["x@usk.de", "hello@apublisher.example"]',))
    store.db.commit()
    picked = quality.channel_emails(store.db, 0.0, "UCsq")["UCsq"]
    assert [e[0] for e in picked] == ["hello@apublisher.example"]
    store.close()


def test_one_inbox_is_not_mailed_twice_under_two_spellings(tmp_path):
    """Google delivers several spellings of one address to one inbox, and the recontact rule used to
    compare strings. One creator publishes one spelling in his description and a "+" tagged one
    behind YouTube's button: unlocking addresses by hand is what creates the second spelling.
    """
    assert outreach.mailbox("Dexy.Contact+dex@googlemail.com") == "dexycontact@gmail.com"
    assert outreach.mailbox("dexycontact@gmail.com") == "dexycontact@gmail.com"
    assert outreach.mailbox("DEXYCONTACT@GMAIL.COM") == "dexycontact@gmail.com"
    # a dot elsewhere can be a different person, so only the tag goes
    assert outreach.mailbox("first.last+news@studio.de") == "first.last@studio.de"
    assert outreach.mailbox("first.last@studio.de") == "first.last@studio.de"
    assert outreach.mailbox("not an address") == "not an address"

    store = outreach.open_store(str(tmp_path / "c.db"))
    now = 1_700_000_000
    store.db.execute(
        """INSERT INTO outreach_messages (campaign_id, target_kind, target_id, name, email, subject, body,
                                          status, queued_at, sent_at)
           VALUES (1, 'youtube', 'UC1', 'Dex', 'dexycontact@googlemail.com', 's', 'b', 'sent', ?, ?)""",
        (now, now))
    store.db.commit()
    # the same inbox, written the other way, is seen as the same person
    assert outreach.blocked(store, "dexycontact+dex@gmail.com", now + 86400) == "contacted recently"
    assert outreach.blocked(store, "dexy.contact@gmail.com", now + 86400) == "contacted recently"
    assert outreach.blocked(store, "someoneelse@gmail.com", now + 86400) is None
    # and once it is old enough, writing again is fine
    assert outreach.blocked(store, "dexycontact+dex@gmail.com",
                            now + (outreach.RECONTACT_DAYS + 1) * 86400) is None

    # an opt-out recorded against one spelling holds for every spelling
    store.db.execute("INSERT INTO outreach_suppress (email, reason, at) VALUES (?, 'opted out', ?)",
                     ("quiet.person@gmail.com", now))
    store.db.commit()
    assert outreach.blocked(store, "quietperson+yt@googlemail.com", now) == "opted out"
    store.close()


def test_the_owner_sees_one_before_any_creator_does(store):
    """A campaign's first run sends one copy to the owner and pauses. The machinery for the launch
    that matters had never once delivered an email, and a send is not undoable: this is the dress
    rehearsal. Two copies go out, with and without the List-Unsubscribe header, so whether that
    header costs the Primary tab is something to look at rather than argue about.
    """
    out = outreach.create_campaign(store, dict(SPEC), GAMES, own={1, 99}, now=NOW)   # not previewed: no stamp
    outreach.set_status(store, out["id"], "approved", now=NOW)
    smtp = FakeSMTP()
    s = sender(store, smtp, preview_to="me@example.com")
    s.send_due()

    # nothing went to a creator
    assert [m for m in smtp.sent if "example.com" not in str(m["To"])] == []
    assert len(smtp.sent) == 2
    assert all(str(m["To"]) == "me@example.com" for m in smtp.sent)
    assert str(smtp.sent[0]["Subject"]).startswith("[preview] ")
    assert "no unsubscribe header" in str(smtp.sent[1]["Subject"])
    assert smtp.sent[0]["List-Unsubscribe"] and not smtp.sent[1]["List-Unsubscribe"]
    assert "Pomo Valley" in smtp.sent[0].get_content()   # the real email, not a stub

    c = store.db.execute("SELECT status, paused_reason, preview_at FROM outreach_campaigns WHERE id = ?",
                         (out["id"],)).fetchone()
    assert c[0] == "paused" and c[2] and "resume" in c[1]
    assert store.db.execute("SELECT COUNT(*) FROM outreach_messages WHERE status = 'queued'").fetchone()[0] == 3

    # resumed, it sends for real, and previews no more
    outreach.set_status(store, out["id"], "approved", now=NOW)
    smtp2 = FakeSMTP()
    sender(store, smtp2, preview_to="me@example.com").send_due()
    assert smtp2.sent and all("example.com" not in str(m["To"]) for m in smtp2.sent)


def test_without_a_preview_address_it_waits_rather_than_sending(store):
    """Failing closed: a missing MAIL_PREVIEW_TO stops the campaign instead of quietly mailing 160
    creators unseen. The reason says what to do.
    """
    out = outreach.create_campaign(store, dict(SPEC), GAMES, own={1, 99}, now=NOW)
    outreach.set_status(store, out["id"], "approved", now=NOW)
    smtp = FakeSMTP()
    sender(store, smtp).send_due()
    assert smtp.sent == []
    row = store.db.execute("SELECT status, paused_reason FROM outreach_campaigns WHERE id = ?", (out["id"],)).fetchone()
    assert row[0] == "paused" and "MAIL_PREVIEW_TO" in row[1]
