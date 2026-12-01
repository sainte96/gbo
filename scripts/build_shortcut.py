"""Builds the Gbọ́ iOS Shortcut as a signed, importable .shortcut file.

Usage (macOS):  python3 scripts/build_shortcut.py
Output:         shortcut/Gbọ́.shortcut  (AirDrop it to an iPhone and tap to import)

The access key is not baked in. On import, Shortcuts asks the person to paste their
own key, so the same file can go to every friend.

Actions:
  1. Text            ← filled by the import question (the person's key)
  2. Get Contents of URL   POST the shared voice note, Authorization: Bearer <key>
  3. Show Result     the transcript (and English version)
  4. Copy to Clipboard
"""

import plistlib
import subprocess
import sys
import uuid
from pathlib import Path

ENDPOINT = "https://gbo-phi.vercel.app/api/transcribe?format=text"
ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "shortcut"
# `shortcuts sign` rejects its input unless the name ends in .shortcut.
UNSIGNED = OUT_DIR / "Gbo-unsigned.shortcut"
SIGNED = OUT_DIR / "Gbọ́.shortcut"

OBJECT_REPLACEMENT = "￼"  # Shortcuts' placeholder character for an inline variable


def token_string(text: str, attachments: dict[str, dict] | None = None) -> dict:
    return {
        "Value": {"string": text, "attachmentsByRange": attachments or {}},
        "WFSerializationType": "WFTextTokenString",
    }


def action_output(output_uuid: str, name: str) -> dict:
    return {"Type": "ActionOutput", "OutputUUID": output_uuid, "OutputName": name}


def attachment(value: dict) -> dict:
    return {"Value": value, "WFSerializationType": "WFTextTokenAttachment"}


def build() -> dict:
    key_uuid = str(uuid.uuid4()).upper()
    request_uuid = str(uuid.uuid4()).upper()

    bearer = "Bearer "
    auth_value = token_string(
        bearer + OBJECT_REPLACEMENT,
        {f"{{{len(bearer)}, 1}}": action_output(key_uuid, "Text")},
    )

    actions = [
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.gettext",
            "WFWorkflowActionParameters": {
                "UUID": key_uuid,
                "WFTextActionText": "PASTE-YOUR-GBO-KEY-HERE",
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.downloadurl",
            "WFWorkflowActionParameters": {
                "UUID": request_uuid,
                "WFURL": ENDPOINT,
                "WFHTTPMethod": "POST",
                "ShowHeaders": True,
                "WFHTTPHeaders": {
                    "Value": {
                        "WFDictionaryFieldValueItems": [
                            {
                                "WFItemType": 0,
                                "WFKey": token_string("Authorization"),
                                "WFValue": auth_value,
                            }
                        ]
                    },
                    "WFSerializationType": "WFDictionaryFieldValue",
                },
                "WFHTTPBodyType": "File",
                "WFRequestVariable": attachment({"Type": "ExtensionInput"}),
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.showresult",
            "WFWorkflowActionParameters": {
                "Text": token_string(
                    OBJECT_REPLACEMENT,
                    {"{0, 1}": action_output(request_uuid, "Contents of URL")},
                ),
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.setclipboard",
            "WFWorkflowActionParameters": {
                "WFInput": attachment(action_output(request_uuid, "Contents of URL")),
            },
        },
    ]

    return {
        "WFWorkflowName": "Gbọ́",
        "WFWorkflowActions": actions,
        "WFWorkflowClientVersion": "2607.0.2",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        # Orange tile; glyph 59511 is a stock Shortcuts glyph seen in exported files.
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 4251333119, "WFWorkflowIconGlyphNumber": 59511},
        # Show in the Share Sheet, accepting files and media (WhatsApp shares voice notes as files).
        "WFWorkflowTypes": ["ActionExtension"],
        "WFWorkflowInputContentItemClasses": ["WFGenericFileContentItem", "WFAVAssetContentItem"],
        "WFWorkflowHasShortcutInputVariables": True,
        "WFWorkflowOutputContentItemClasses": [],
        "WFQuickActionSurfaces": [],
        "WFWorkflowImportQuestions": [
            {
                "ActionIndex": 0,
                "Category": "Parameter",
                "ParameterKey": "WFTextActionText",
                "Text": "Paste your Gbọ́ key (ask Dara if you don't have one).",
                "DefaultValue": "",
            }
        ],
    }


def main() -> None:
    OUT_DIR.mkdir(exist_ok=True)
    with UNSIGNED.open("wb") as f:
        plistlib.dump(build(), f, fmt=plistlib.FMT_BINARY)

    # "anyone" signing lets people import it from a file or AirDrop, not only from your contacts.
    result = subprocess.run(
        ["shortcuts", "sign", "--mode", "anyone", "--input", str(UNSIGNED), "--output", str(SIGNED)],
        capture_output=True,
        text=True,
    )
    UNSIGNED.unlink(missing_ok=True)
    if result.returncode != 0 or not SIGNED.exists():
        sys.exit(f"Signing failed: {result.stderr.strip() or result.stdout.strip()}")
    print(f"Built {SIGNED.relative_to(ROOT)} ({SIGNED.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
