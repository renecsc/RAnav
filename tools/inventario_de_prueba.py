"""Crea crates/server/tests/inventario-inventado.xlsx: una planilla con la forma del formulario A-AC-5 y datos inventados.

Lleva a propósito lo que trae una planilla real: celdas combinadas, fórmulas, cabeceras con espacios de más, una cantidad «X»,
códigos repetidos, filas incompletas, una fila vacía en medio de una tabla y el pie con firmas y correos.

Uso: python3 tools/inventario_de_prueba.py   (necesita openpyxl)
"""
from pathlib import Path
from openpyxl import Workbook

wb = Workbook()
portada = wb.active
portada.title = "PORTADA"
portada["A1"] = "Planilla inventada para las pruebas"
s = wb.create_sheet("A-AC-5 INVENTADA")
for i, t in enumerate(["CUERPO INVENTADO", "FORM.- A-AC - 5", "MANIFIESTO DE CARGA"], 1):
    s.cell(i, 1, t)
    s.merge_cells(start_row=i, start_column=1, end_row=i, end_column=8)
s["A5"], s["C5"], s["F5"] = "CUERPO DE BOMBEROS", "Inventado", "FECHA"

CAB = ["ITEM", "NRO. INVENTARIO", "DESCRIPCION DEL ELEMENTO", "ACCESORIOS", "CANTIDAD", "PESO UNITARIO EN (KG)", "PESO TOTAL EN KG", "UBICACIÓN"]
CAB2 = ["ITEM", "NRO.        INVENTARIO", *CAB[2:]]
VACIA = None
TABLAS = [
    ("MATERIAL DE CUERDAS", CAB, [
        (1, "XX-MAT-01", "Arnés inventado ", "NO", 3, 1, "CAJA "),
        (2, "XX-MAT-02", "Cuerda estática  inventada 11 mm", "Bolsa", 2, 4.5, "XX-BOL-01"),
        (3, "XX-MAT-03", "Mosquetón inventado", "NO", 12, "0,08", "XX-BOL-01"),
        (4, "xx-mat-02", "Cuerda repetida", "NO", 1, 1, "CAJA"),
        (5, None, "Polea sin número", "NO", 1, 0.3, "CAJA"),
        VACIA,
        (6, "XX-MAT-06", "Cinta inventada después de una fila vacía", "NO", 5, 0.1, "XX-BOL-01"),
        VACIA,
        (None, "XX-MAT-07", "Cinta sin ítem después de una fila vacía", "NO", 5, 0.1, "XX-BOL-01"),
    ]),
    ("EQUIPO DE NAVEGACIONES", CAB2, [(7, "XX-NAV-01", "Brújula inventada", "Cordón", 4, 0.05, "ESTANTE 1")]),
    ("EQUIPAMIENTO MEDICO", CAB2, [(8, "XX-MED-01", "Gasas inventadas", "NO", "X", 0.1, "XX-CAJ-01"), (9, "XX-MED-02", None, "NO", 1, 0.1, "XX-CAJ-01")]),
    ("DRONES INVENTADOS", CAB2, [(10, "XX-DRO-01", "Dron inventado", "3 baterías", 1, 1.2, None)]),
    ("BOLSOS CONTENEDORES, MOCHILAS Y OTROS", CAB2, [(11, "XX-BOL-01", "Bolso inventado", "NO", 1, 2, "BODEGA")]),
]
r = 7
for titulo, cab, filas in TABLAS:
    s.cell(r, 1, titulo)
    s.merge_cells(start_row=r, start_column=1, end_row=r, end_column=8)
    r += 1
    for i, t in enumerate(cab, 1):
        s.cell(r, i, t)
    r += 1
    for f in filas:
        if f:
            item, cod, des, acc, can, peso, ubi = f
            for i, v in enumerate([item, cod, des, acc, can, peso, f"=PRODUCT(F{r},E{r})", ubi], 1):
                s.cell(r, i, v)
        r += 1
    r += 1
s.cell(r + 1, 5, "PESO TOTAL (KG)")
s.cell(r + 1, 7, f"=SUM(G9:G{r})")
s.cell(r + 4, 1, "NOMBRE Y FIRMA ENTREGA:__________")
s.cell(r + 6, 2, " enviar a mail: ")
s.cell(r + 6, 3, "nadie@ejemplo.cl")
wb.save(Path(__file__).parent.parent / "crates/server/tests/inventario-inventado.xlsx")
