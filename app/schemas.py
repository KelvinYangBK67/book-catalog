from __future__ import annotations

from datetime import date
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def normalize_semicolon_text(value: object) -> object:
    if not isinstance(value, str):
        return value
    for separator in ('；', '、', '，'):
        value = value.replace(separator, ';')
    return '; '.join(part.strip() for part in value.split(';') if part.strip())


def normalize_semicolon_slots(value: object) -> object:
    if not isinstance(value, str):
        return value
    for separator in ('；', '、', '，'):
        value = value.replace(separator, ';')
    return '; '.join(part.strip() for part in value.split(';'))


def normalize_version_text(value: object) -> object:
    normalized = normalize_semicolon_text(value)
    if not isinstance(normalized, str):
        return normalized
    return '; '.join(
        f'第{part}版' if part.isdecimal() else part
        for part in normalized.split('; ')
    )


def _compact_isbn(value: str) -> str:
    return re.sub(r"[\s-]", "", value).upper()


def _valid_isbn10(value: str) -> bool:
    if not re.fullmatch(r"\d{9}[\dX]", value):
        return False
    digits = [int(character) for character in value[:9]]
    check = 10 if value[-1] == "X" else int(value[-1])
    return (sum((10 - index) * digit for index, digit in enumerate(digits)) + check) % 11 == 0


def _isbn10_as_isbn13(value: str) -> str:
    first_twelve = "978" + value[:9]
    weighted = sum(
        int(digit) * (1 if index % 2 == 0 else 3)
        for index, digit in enumerate(first_twelve)
    )
    return first_twelve + str((10 - weighted % 10) % 10)


def _valid_isbn13(value: str) -> bool:
    if not re.fullmatch(r"97[89]\d{10}", value):
        return False
    weighted = sum(
        int(digit) * (1 if index % 2 == 0 else 3)
        for index, digit in enumerate(value[:12])
    )
    return (10 - weighted % 10) % 10 == int(value[-1])


def _isbn_main(value: str) -> str:
    """Return the printed ISBN body, excluding a local suffix after ``/``."""
    return value.split('/', 1)[0].strip()


def _canonical_isbn(value: str) -> str | None:
    compact = _compact_isbn(_isbn_main(value))
    isbn_shape = bool(
        re.fullmatch(r"\d{9}[\dX]", compact)
        or re.fullmatch(r"\d{13}", compact)
    )
    if not isbn_shape:
        return None
    if len(compact) == 10:
        if _valid_isbn10(compact):
            return _isbn10_as_isbn13(compact)
    elif _valid_isbn13(compact):
        return compact
    return None


def identifier_warnings(value: object) -> list[str]:
    """Derive non-blocking ISBN warnings without persisting validation state."""
    normalized = normalize_semicolon_text(value)
    if not isinstance(normalized, str) or not normalized:
        return []
    warnings: list[str] = []
    for raw_part in normalized.split('; '):
        part = raw_part.strip()
        qualifier = re.search(r'\s*\((?:hbk|pbk|ebook)\.?\)\s*$', part, re.I)
        if qualifier:
            part = part[:qualifier.start()].strip()
        explicit = re.match(r'^ISBN\s*[:：]?\s*(.+)$', part, flags=re.IGNORECASE)
        if explicit:
            main = _compact_isbn(_isbn_main(explicit.group(1)))
            shaped = bool(re.fullmatch(r'\d{9}[\dX]', main) or re.fullmatch(r'\d{13}', main))
            if not shaped:
                warnings.append('ISBN 格式無效，請核對實物；仍可保存。')
            elif not (_valid_isbn10(main) or _valid_isbn13(main)):
                warnings.append('ISBN 校驗碼不正確，請核對實物；仍可保存。')
            continue
        generic = re.match(r'^識別號\s+(.+)$', part)
        if generic:
            main = _compact_isbn(_isbn_main(generic.group(1)))
            if (re.fullmatch(r'\d{9}[\dX]', main) or re.fullmatch(r'97[89]\d{10}', main)) \
                    and not (_valid_isbn10(main) or _valid_isbn13(main)):
                warnings.append('疑似 ISBN，校驗未通過；仍保留為普通識別號。')
    return list(dict.fromkeys(warnings))


def normalize_identifier_text(value: object) -> object:
    normalized = normalize_semicolon_text(value)
    if not isinstance(normalized, str) or not normalized:
        return normalized
    groups: dict[str, list[tuple[int, int, str, bool]]] = {}
    order: list[str] = []
    priorities = {'hbk': 3, 'pbk': 2, 'ebook': 1}
    for position, raw_part in enumerate(normalized.split('; ')):
        part = raw_part.strip()
        part = re.sub(r'^(?:識別號\s*[:：]?\s*)+', '', part).strip()
        qualifier_match = re.search(
            r'\s*\((hbk|pbk|ebook)\.?\)\s*$', part, flags=re.IGNORECASE
        )
        qualifier = qualifier_match.group(1).lower() if qualifier_match else ''
        if qualifier_match:
            part = part[:qualifier_match.start()].strip()
        explicit = re.match(r'^(ISBN|ISSN)\s*[:：]?\s*(.+)$', part, flags=re.IGNORECASE)
        if explicit:
            kind = explicit.group(1).upper()
            content = explicit.group(2).strip()
            if kind == 'ISBN':
                printed_main = _isbn_main(content)
                main = _compact_isbn(printed_main)
                shaped = bool(
                    re.fullmatch(r'\d{9}[\dX]', main)
                    or re.fullmatch(r'\d{13}', main)
                )
                content = _canonical_isbn(content) or (main if shaped else printed_main)
        elif (canonical_isbn := _canonical_isbn(part)) is not None:
            kind, content = 'ISBN', canonical_isbn
        elif re.match(r'^(?:統一書號|统一书号|書號|书号)\s*[:：]?\s*', part):
            match = re.match(
                r'^(統一書號|统一书号|書號|书号)\s*[:：]?\s*(.*)$', part
            )
            assert match is not None
            kind, content = match.group(1), match.group(2).strip()
        else:
            label = re.match(r'^([A-Za-z][A-Za-z0-9_-]*)\s*[:：]?\s+(.+)$', part)
            if label:
                kind, content = label.group(1).upper(), label.group(2).strip()
            else:
                kind, content = '識別號', part
        rendered = f'{kind} {content}'
        if kind not in groups:
            order.append(kind)
            groups[kind] = []
        groups[kind].append((
            priorities.get(qualifier, 0), position, rendered, bool(qualifier)
        ))

    output: list[str] = []
    seen: set[str] = set()
    for kind in order:
        items = groups[kind]
        qualified = [item for item in items if item[3]]
        selected = [max(qualified, key=lambda item: (item[0], -item[1]))] if qualified else items
        for _, _, rendered, _ in selected:
            key = rendered.casefold()
            if key not in seen:
                seen.add(key)
                output.append(rendered)
    return '; '.join(output)



class CleanModel(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")


class WorkEditionRelation(CleanModel):
    edition_id: int
    relation_type: Literal["volume", "contained"] = "contained"
    volume_id: int | None = None

    @model_validator(mode="after")
    def normalize_relation(self) -> "WorkEditionRelation":
        if self.relation_type == "contained":
            self.volume_id = None
        return self


class WorkInput(CleanModel):
    title: str = Field(min_length=1, max_length=500)
    subtitle: str = Field(default="", max_length=500)
    authors: str = Field(default="", max_length=1000)
    scripts: str = Field(default="", max_length=500)
    tag_ids: list[int] = Field(default_factory=list)
    tag_names: list[str] = Field(default_factory=list)
    edition_relations: list[WorkEditionRelation] | None = Field(default=None, max_length=200)

    @field_validator('authors', 'scripts', mode='before')
    @classmethod
    def normalize_lists(cls, value: object) -> object:
        return normalize_semicolon_text(value)

    @field_validator('tag_names', mode='before')
    @classmethod
    def normalize_tag_names(cls, value: object) -> object:
        raw_items = [value] if isinstance(value, str) else (value or [])
        return [
            part.strip()
            for item in raw_items
            for part in str(normalize_semicolon_text(str(item))).split(';')
            if part.strip()
        ]


class EditionWorkRelation(CleanModel):
    work_id: int
    relation_type: Literal["volume", "contained"] = "contained"
    volume_id: int | None = None

    @model_validator(mode="after")
    def normalize_relation(self) -> "EditionWorkRelation":
        if self.relation_type == "contained":
            self.volume_id = None
        return self


class EditionInput(CleanModel):
    title: str = Field(default="", max_length=500)
    subtitle: str = Field(default="", max_length=500)
    work_ids: list[int] = Field(default_factory=list, max_length=200)
    work_relations: list[EditionWorkRelation] = Field(default_factory=list, max_length=200)
    existing_edition_id: int | None = None
    identifier: str = Field(default="", max_length=1000)
    translator: str = Field(default="", max_length=500)
    responsibility: str = Field(default="", max_length=1000)
    other_title: str = Field(default="", max_length=1000)
    other_subtitle: str = Field(default="", max_length=1000)
    translated_title: str = Field(default="", max_length=500)
    translated_subtitle: str = Field(default="", max_length=500)
    translated_scripts: str = Field(default="", max_length=500)
    edition_scripts: str = Field(default="", max_length=500)
    version: str = Field(default="", max_length=200)
    publisher: str = Field(default="", max_length=500)
    publisher_id: int | None = None
    publisher_canonical: str = ""
    publication_year: int | str | None = None
    series: str = Field(default='', max_length=500)
    force_new_edition: bool = False

    @field_validator("work_ids", mode="before")
    @classmethod
    def normalize_work_ids(cls, value: object) -> object:
        if isinstance(value, str):
            value = normalize_semicolon_text(value).split("; ")
        return list(dict.fromkeys(int(item) for item in (value or []) if str(item).strip()))

    @model_validator(mode='before')
    @classmethod
    def normalize_paired_titles(cls, value: object) -> object:
        if isinstance(value, dict):
            value = dict(value)
            for field in ('other_title', 'other_subtitle'):
                if field in value:
                    value[field] = normalize_semicolon_slots(value[field])
        return value

    @field_validator(
        'translator', 'responsibility', 'edition_scripts', 'translated_scripts', 'series', mode='before'
    )
    @classmethod
    def normalize_lists(cls, value: object) -> object:
        return normalize_semicolon_text(value)

    @field_validator('identifier', mode='before')
    @classmethod
    def normalize_identifiers(cls, value: object) -> object:
        return normalize_identifier_text(value)

    @field_validator('version', mode='before')
    @classmethod
    def normalize_versions(cls, value: object) -> object:
        return normalize_version_text(value)

    @field_validator("publication_year", mode="before")
    @classmethod
    def empty_year_is_none(cls, value: object) -> object:
        if value in (None, ""):
            return None
        text = str(value).strip().replace("\u2014", "\u2013").replace("-", "\u2013")
        parts = text.split("\u2013")
        if len(parts) not in {1, 2} or not all(part.isdigit() for part in parts):
            raise ValueError("\u51fa\u7248\u5e74\u4efd\u61c9\u70ba\u5e74\u4efd\u6216\u5e74\u4efd\u7bc4\u570d\uff0c\u4f8b\u5982 2002\u20132003")
        years = [int(part) for part in parts]
        if any(year < 0 or year > 9999 for year in years) or years != sorted(years):
            raise ValueError("\u51fa\u7248\u5e74\u4efd\u7bc4\u570d\u7121\u6548")
        return years[0] if len(years) == 1 or years[0] == years[1] else f"{years[0]}\u2013{years[1]}"


class VolumeInput(CleanModel):
    id: int | None = None
    position: int | None = Field(default=None, ge=0)
    volume_number: str = Field(default="", max_length=100)
    volume_title: str = Field(default="", max_length=500)
    identifier: str = Field(default="", max_length=1000)
    version: str = Field(default="", max_length=200)
    publication_year: int | str | None = None
    responsibility: str = Field(default="", max_length=1000)

    @field_validator("identifier", mode="before")
    @classmethod
    def normalize_identifiers(cls, value: object) -> object:
        return normalize_identifier_text(value)

    @field_validator("version", mode="before")
    @classmethod
    def normalize_versions(cls, value: object) -> object:
        return normalize_version_text(value)

    @field_validator("responsibility", mode="before")
    @classmethod
    def normalize_responsibility(cls, value: object) -> object:
        return normalize_semicolon_text(value)

    @field_validator("publication_year", mode="before")
    @classmethod
    def normalize_publication_year(cls, value: object) -> object:
        if value in (None, ""):
            return None
        text = str(value).strip().replace("—", "–").replace("-", "–")
        parts = text.split("–")
        if len(parts) not in {1, 2} or not all(part.isdigit() for part in parts):
            raise ValueError("冊級出版年份應為年份或年份範圍，例如 2002–2003")
        years = [int(part) for part in parts]
        if any(year < 0 or year > 9999 for year in years) or years != sorted(years):
            raise ValueError("冊級出版年份範圍無效")
        return years[0] if len(years) == 1 or years[0] == years[1] else f"{years[0]}–{years[1]}"


class CopyInput(CleanModel):
    volume_id: int | None = None
    acquisition_date: date | None = None
    location: str = Field(default="", max_length=500)
    reading_record: str = Field(default="", max_length=5000)

    @field_validator("acquisition_date", mode="before")
    @classmethod
    def empty_date_is_none(cls, value: object) -> object:
        return None if value in (None, "") else value


class CopyUpdateInput(CopyInput):
    pass


class BookInput(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    work: WorkInput
    edition: EditionInput
    volume: VolumeInput = Field(default_factory=VolumeInput)
    copy_: CopyInput = Field(alias="copy")




class BatchItem(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    volume: VolumeInput
    copy_: CopyInput = Field(alias="copy")

    @model_validator(mode="after")
    def check_new_volume(self) -> "BatchItem":
        if not self.volume.volume_number:
            raise ValueError("批量建立時每行均須填寫冊號")
        if self.volume.id is not None or self.volume.position is not None or self.copy_.volume_id is not None:
            raise ValueError("批量建立不可指定已有冊或排列位置")
        return self


class BookBatchInput(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    work: WorkInput
    edition: EditionInput
    items: list[BatchItem] = Field(default_factory=list, min_length=1, max_length=500)
    # Legacy parallel lists and their common defaults.
    volume: VolumeInput = Field(default_factory=VolumeInput)
    copy_: CopyInput | None = Field(default=None, alias="copy")
    volume_numbers: list[str] = Field(default_factory=list, min_length=1, max_length=500)
    volume_titles: list[str] = Field(default_factory=list, max_length=500)

    @field_validator("volume_numbers", "volume_titles", mode="before")
    @classmethod
    def normalize_slots(cls, value: object) -> object:
        if isinstance(value, str):
            value = normalize_semicolon_slots(value).split("; ")
        if isinstance(value, list):
            return [str(item).strip() if item is not None else "" for item in value]
        return value

    @model_validator(mode="after")
    def validate_rows(self) -> "BookBatchInput":
        if self.items:
            if self.model_fields_set & {"volume", "copy_", "volume_numbers", "volume_titles"}:
                raise ValueError("逐冊資料不可混用共用欄位或冊號清單")
        else:
            if not self.volume_numbers or self.copy_ is None:
                raise ValueError("請提供逐冊資料，或冊號清單及館藏資料")
            if len(self.volume_titles) > len(self.volume_numbers):
                raise ValueError("冊名數量不可超過冊號數量")
            defaults = self.volume.model_dump()
            self.items = [
                BatchItem(volume={
                    **defaults, "volume_number": number,
                    "volume_title": self.volume_titles[i] if i < len(self.volume_titles) else "",
                }, copy=self.copy_)
                for i, number in enumerate(self.volume_numbers)
            ]
        seen = set()
        for index, item in enumerate(self.items, 1):
            key = (item.volume.volume_number.casefold(), item.volume.volume_title.casefold())
            if key in seen:
                raise ValueError(f"第 {index} 行的冊號與冊名重複")
            seen.add(key)
        return self


class VolumeRecord(BaseModel):
    id: int
    edition_id: int
    position: int
    volume_number: str
    volume_title: str
    identifier: str
    version: str
    publication_year: int | str | None
    responsibility: str
    effective_metadata: dict[str, object] = Field(default_factory=dict)


class CopyRecord(BaseModel):
    volume_id: int
    acquisition_date: date | None
    location: str
    reading_record: str


class BookRecord(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: int
    edition_id: int
    volume_id: int
    work: WorkInput
    edition: EditionInput
    volume: VolumeRecord
    edition_effective_metadata: dict[str, object] = Field(default_factory=dict)
    copy_: CopyRecord = Field(alias="copy")


class WorkReference(BaseModel):
    id: int
    title: str
    subtitle: str = ""
    authors: str = ""
    scripts: str = ""


class CopyDetail(BaseModel):
    id: int
    volume_id: int
    edition_id: int | None = None
    acquisition_date: date | None
    location: str
    reading_record: str
    effective_metadata: dict[str, object] = Field(default_factory=dict)


class EditionIdentifierMoveInput(BaseModel):
    volume_id: int


class CopySummary(BaseModel):
    id: int
    volume_id: int
    acquisition_date: date | None = None
    location: str
    reading_record: str = ""


class VolumeGroup(BaseModel):
    id: int
    volume: VolumeRecord
    copies: list[CopySummary]


class VolumeDetail(BaseModel):
    id: int
    volume: VolumeRecord
    copies: list[CopyDetail]


class EditionGroup(BaseModel):
    id: int
    edition: EditionInput
    effective_metadata: dict[str, object] = Field(default_factory=dict)
    volumes: list[VolumeGroup]


class EditionDetail(EditionGroup):
    works: list[WorkReference] = Field(default_factory=list)


class EditionSummary(BaseModel):
    id: int
    title: str
    subtitle: str
    translated_title: str
    translated_subtitle: str
    identifier: str
    publisher: str
    publisher_canonical: str
    publication_year: int | str | None
    version: str
    series: str
    edition_scripts: str
    translated_scripts: str
    work_ids: list[int]
    work_relations: list[EditionWorkRelation]
    effective_metadata: dict[str, object] = Field(default_factory=dict)
    volume_count: int
    copy_count: int


class TagInput(CleanModel):
    name: str = Field(min_length=1, max_length=200)
    parent_id: int | None = None


class TagRecord(BaseModel):
    id: int
    name: str
    parent_id: int | None
    path: str
    has_children: bool = False
    assigned_work_count: int = 0
    direct_work_count: int = 0


class PublisherNormalizationInput(CleanModel):
    canonical_name: str = Field(min_length=1, max_length=500)
    aliases: list[str] = Field(default_factory=list)


class PublisherRecord(BaseModel):
    id: int
    canonical_name: str
    aliases: list[str]


class WorkSummary(BaseModel):
    id: int
    title: str
    subtitle: str
    authors: str
    scripts: str
    edition_count: int
    volume_count: int
    copy_count: int
    tags: list[TagRecord]
    publishers: list[str]
    locations: list[str]
    years: list[int | str]
    effective_scripts: list[str]


class WorkDetail(BaseModel):
    id: int
    work: WorkInput
    editions: list[EditionGroup]
