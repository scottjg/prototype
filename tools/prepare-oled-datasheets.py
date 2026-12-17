"""Rebuild the walkthrough PDF excerpts from the bundled originals with pypdf."""

from pathlib import Path

from pypdf import PdfReader, PdfWriter

root = Path(__file__).resolve().parents[1] / "site" / "datasheets"


def excerpt(original, output, pages):
    reader = PdfReader(root / original)
    writer = PdfWriter()
    for page in pages:
        writer.add_page(reader.pages[page - 1], excluded_keys=["/Annots", "/AA"])
    writer.write(root / output)


# Keep the mechanical drawing for the four-pin module, pinout and electrical specs.
excerpt("ER-OLEDM0.96-1_Series_Datasheet.pdf", "ER-OLEDM0.96-1-I2C-excerpt.pdf", [5, 6, 8, 9])
# I2C, display RAM, commands, addressing, charge pump and initialization.
excerpt(
    "SSD1306.pdf",
    "SSD1306-I2C-excerpt.pdf",
    [19, 20, 21, 25, 28, 30, 31, 32, 33, 34, 35, 36, 37, 62, 64],
)
