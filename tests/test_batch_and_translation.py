import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pydantic import ValidationError

from app.database import initialize, transaction
from app.export import export_csv, export_document
from app.import_csv import preview_csv
from app.import_json import import_json_document
from app.merge_service import MergeConflict, merge_editions
from app.repository import (
    create_book, create_books_batch, get_book, list_books, list_editions,
    list_works, update_edition_details,
)
from app.schemas import BookBatchInput, BookInput, EditionInput


class BatchAndTranslationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        env = patch.dict(os.environ, LIBRARY_DATABASE=str(self.root / "sample.sqlite"))
        env.start()
        self.addCleanup(env.stop)
        initialize()
        self.work = {"title": "Atlas", "scripts": "德文"}
        self.edition = {
            "edition_scripts": "英文", "translated_scripts": "中文",
            "translated_title": "地圖集", "translator": "李先生", "publication_year": 2018,
        }
        self.items = [
            {"volume": {"volume_number": "1", "identifier": "9780306406157"},
             "copy": {"location": "東架"}},
            {"volume": {"volume_number": "2", "identifier": "9783161484100",
                        "volume_title": "地勢", "version": "2", "responsibility": "陳校",
                        "publication_year": "2019-2020"},
             "copy": {"location": "西架", "acquisition_date": "2025-11-07", "reading_record": "已讀"}},
        ]

    def batch(self, **fields):
        return BookBatchInput(work=self.work, edition=self.edition, **fields)

    def test_ordered_rows_keep_overrides_and_inheritance_on_reuse(self):
        batch = self.batch(items=self.items)
        first, second = create_books_batch(batch)
        self.assertEqual(first["edition_id"], second["edition_id"])
        self.assertEqual(first["volume"]["effective_metadata"]["publication_year"]["value"], 2018)
        self.assertIsNone(first["volume"]["publication_year"])
        self.assertEqual(first["volume"]["identifier"], "ISBN 9780306406157")
        self.assertEqual(second["volume"]["identifier"], "ISBN 9783161484100")
        self.assertEqual(second["volume"]["publication_year"], "2019–2020")
        self.assertEqual(second["volume"]["version"], "第2版")
        self.assertEqual(second["volume"]["responsibility"], "陳校")
        self.assertEqual(second["copy"]["location"], "西架")
        self.assertEqual(second["copy"]["reading_record"], "已讀")
        again = create_books_batch(batch)
        self.assertEqual([x["volume_id"] for x in again], [first["volume_id"], second["volume_id"]])
        self.assertEqual(len(list_books()), 4)
        self.assertEqual(list_editions()[0]["volume_count"], 2)

    def test_late_failure_leaves_no_partial_book(self):
        with transaction() as db:
            db.execute("""CREATE TRIGGER reject_second BEFORE INSERT ON copies
                          WHEN NEW.location = '西架' BEGIN SELECT RAISE(ABORT, 'second'); END""")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "second"):
            create_books_batch(self.batch(items=self.items))
        document = export_document()
        for key in ("works", "editions", "volumes", "copies"):
            self.assertEqual(document[key], [])

    def test_legacy_slots_and_invalid_combinations(self):
        batch = self.batch(volume_numbers="上; 下", volume_titles="; 附錄", copy={"location": "東架"})
        rows = create_books_batch(batch)
        self.assertEqual([r["volume"]["volume_title"] for r in rows], ["", "附錄"])
        for fields in [
            {}, {"items": []}, {"items": self.items, "volume_numbers": ["1"]},
            {"items": [self.items[0]] * 2}, {"items": [self.items[0]] * 501},
            {"items": [{"volume": {"volume_number": ""}, "copy": {}}]},
            {"volume_numbers": ["1"], "volume_titles": ["甲", "乙"], "copy": {}},
            {"volume_numbers": "上;;下", "copy": {}},
        ]:
            with self.subTest(fields=fields), self.assertRaises(ValidationError):
                self.batch(**fields)
        self.items[1]["volume"]["publication_year"] = "2024-2022"
        with self.assertRaises(ValidationError) as caught:
            self.batch(items=self.items)
        self.assertEqual(caught.exception.errors()[0]["loc"], ("items", 1, "volume", "publication_year"))

    def test_upgrade_preserves_ambiguous_language_and_old_edit_clients(self):
        old = {**self.edition}
        del old["translated_scripts"]
        created = create_book(BookInput(work=self.work, edition=old, copy={}))
        with transaction() as db:
            db.execute("ALTER TABLE editions DROP COLUMN translated_scripts")
        initialize()
        initialize()
        record = get_book(created["id"])
        self.assertEqual(record["edition"]["translated_scripts"], "")
        self.assertEqual(record["edition_effective_metadata"]["scripts"]["value"], "英文")
        update_edition_details(created["edition_id"], EditionInput(**self.edition))
        update_edition_details(created["edition_id"], EditionInput(**old))
        self.assertEqual(get_book(created["id"])["edition"]["translated_scripts"], "中文")
        update_edition_details(created["edition_id"], EditionInput(**old, translated_scripts=""))
        self.assertEqual(get_book(created["id"])["edition"]["edition_scripts"], "英文")
        self.assertEqual(get_book(created["id"])["edition"]["translated_scripts"], "")

    def test_languages_survive_search_matching_merge_and_exports(self):
        first, _ = create_books_batch(self.batch(items=self.items))
        document = export_document()
        restored = self.root / "restored.sqlite"
        initialize(restored)
        import_json_document(document, restored)
        for edition in [list_books(path=restored)[0]["edition"], preview_csv(export_csv().body)[0]["book"]["edition"]]:
            self.assertEqual(edition["edition_scripts"], "英文")
            self.assertEqual(edition["translated_scripts"], "中文")
        other = create_book(BookInput(work=self.work, edition={**self.edition, "translated_scripts": "藏文"}, copy={}))
        self.assertNotEqual(first["edition_id"], other["edition_id"])
        self.assertEqual(list_works("藏文")[0]["effective_scripts"], ["中文", "藏文"])
        self.assertEqual(len(list_books("中文")), 2)
        self.assertEqual(len(list_editions("英文")), 2)
        self.assertEqual(list_editions("藏文")[0]["id"], other["edition_id"])
        with self.assertRaises(MergeConflict):
            merge_editions(first["edition_id"], other["edition_id"])
        self.assertEqual(len(list_editions()), 2)
