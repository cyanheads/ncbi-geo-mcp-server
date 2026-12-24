# Attribute names in GEO

Submitters choose both the name and the value of an attribute. The numbers are GEO records with that name or value on 2026-12-23, studies and samples together.

Upper and lower case do not matter, and neither does a space, hyphen, or underscore: `cell type` is `cell_type`, and `wild type` is `wild-type`. Leaving the separator out does matter: `celltype`, `wildtype`, `timepoint`, and `MCF7` are separate entries. So is a unit: `age` does not find `age (years)`.

## Names

| Trait | Names to list |
|:--|:--|
| Sex | `gender` (1.38 million), `sex` (1.38 million) |
| Age | `age` (1.95 million), `age (years)` (44,000), `age at diagnosis` (36,000), `age (yrs)` (23,000), `donor age` (10,000) |
| Development | `developmental stage` (288,000), `stage` (147,000), `dev stage` (66,000), `development stage` (20,000) |
| Time | `time` (371,000), `time point` (203,000), `timepoint` (139,000), `day` (32,000), `time (h)` (5,000) |
| Tissue | `tissue` (4.07 million), `brain region` (1.00 million), `tissue type` (76,000), `region` (46,000), `organ` (19,000), `tissue source` (16,000), `tissue/cell type` (16,000) |
| Cell type | `cell type` (2.59 million), `cell subtype` (36,000), `celltype` (25,000), `cell population` (16,000), `tissue/cell type` (16,000) |
| Cell line | `cell line` (1.32 million), `cell` (8,000), `cells` (8,000), `cell line background` (4,000), `parental cell line` (3,000) |
| Strain or variety | `strain` (1.78 million), `strain background` (57,000), `strain/background` (45,000), `cultivar` (43,000), `ecotype` (37,000), `genetic background` (30,000), `background strain` (21,000), `mouse strain` (14,000) |
| Genotype | `genotype` (1.69 million), `genotype/variation` (230,000), `transfection` (15,000), `shRNA` (9,000), `mutation` (9,000), `transgene` (9,000) |
| Treatment | `treatment` (2.01 million), `agent` (85,000), `infection` (53,000), `stimulation` (31,000), `compound` (25,000), `treatment group` (24,000), `treated with` (18,000), `drug` (7,000), `stimulus` (7,000) |
| Dose | `dose` (76,000), `concentration` (24,000) |
| Disease | `disease state` (398,000), `diagnosis` (131,000), `disease` (119,000), `disease status` (54,000), `phenotype` (53,000), `histology` (40,000), `status` (35,000), `subject status` (29,000) |
| Tumor | `grade` (37,000), `tumor stage` (34,000), `tumor type` (25,000), `stage` (147,000, also development) |
| Person | `patient id` (114,000), `donor id` (102,000), `individual` (97,000), `donor` (83,000), `subject id` (75,000), `subject` (52,000), `patient` (51,000) |
| Design | `batch` (315,000), `group` (154,000), `condition` (145,000), `replicate` (127,000), `biological replicate` (29,000) |
| Antibody | `chip antibody` (241,000), `antibody` (160,000), `antibodies` (2,000) |

## Values

| Meaning | Values to list |
|:--|:--|
| Female, male | `sex`: `female` (409,000), `F` (99,000), `male` (706,000), `M` (117,000). `gender`: `female` (290,000), `F` (73,000), `male` (335,000), `M` (648,000). |
| Untreated | `none` (77,000), `control` (70,000), `untreated` (68,000), `DMSO` (44,000), `vehicle` (25,000), `PBS` (12,000), `mock` (10,000) |
| Healthy | `healthy control` (20,000), `control` (20,000), `normal` (18,000), `healthy` (17,000), all under `disease state` |
| Wild type | `WT` (309,000), `wild type` (171,000), `wildtype` (39,000), all under `genotype` |
| Black 6 mouse | `C57BL/6J` (504,000), `C57BL/6` (358,000), `C57Bl6` (16,000), all under `strain` |
| Blood cells | `PBMC` (41,000 under `tissue`, 44,000 under `cell type`), `peripheral blood mononuclear cells` (12,000 under each) |
| Blood | `blood` (179,000), `whole blood` (152,000), `peripheral blood` (90,000), under `tissue` |

Singular and plural are separate as well: `cell type: fibroblast` has 14,000 records and `cell type: fibroblasts` 6,000.

## Field tags for the text query

Put a tag straight after a word or a quoted phrase: `fibrosis[TITL] AND "Mus musculus"[ORGN]`. Combine with `AND`, `OR`, and `NOT` in capitals. The search tools' own inputs cover most of these.

| Tag | Searches |
|:--|:--|
| `[TITL]`, `[DESC]` | Title, and summary or description |
| `[MESH]` | MeSH terms |
| `[SRC]` | Sample source |
| `[ATTR]`, `[ATNM]` | A whole `name: value` pair in quotes, and an attribute name |
| `[AUTH]`, `[INST]` | Contributor, and the submitter's institute |
| `[PROJ]` | Project, such as ENCODE |
| `[PDAT]`, `[UDAT]` | Release date and update date, as `2024/01/01:2024/12/31[PDAT]` |
