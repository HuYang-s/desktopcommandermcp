# Vendored spreadsheet runtime

Desktop Commander vendors the Node runtime portions of ExcelJS 4.4.0, Archiver 8.0.0, and readdir-glob 4.0.0 so its supported Worker package can ship an audited, reproducible spreadsheet dependency chain.

The original package source and licenses are retained in each directory. The workbook runtime code is otherwise unmodified. Only package manifests are changed: ExcelJS uses the bundled Archiver 8, unzipper 0.12.5, and UUID 11; Archiver uses the bundled readdir-glob 4; and readdir-glob uses minimatch 11.0.10.

The three `.tgz` files are the exact local package inputs referenced by the Worker lockfile. Keep each archive synchronized with its adjacent source directory and manifest; `npm run verify:npm-package` verifies a fresh consumer installation, an XLSX round-trip, and a zero-vulnerability production audit.
