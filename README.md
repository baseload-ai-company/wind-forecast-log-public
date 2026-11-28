# GB Wind Forecast — Public Forecast Log

Timestamped, append-only log of our day-ahead (D+1) GB wind generation forecasts.

**Why this repo exists:** every forecast is committed *before* the outcome is known. Git commit timestamps make the log verifiable. Any public accuracy figure we report is computed **only** from forecasts in this log — never from backtests.

## Rules

1. **No leakage from stitched archives.** Weather inputs come only from Open-Meteo Single Runs (as-issued model runs), never from stitched Historical Forecast / Previous Runs series.
2. **As-of-gate-closure inputs.** Conservatively, the D-1 18z run is used for D+1. Later runs are enabled only after measured publication delay leaves at least 1 h margin.
3. **Append-only.** Forecast files are never edited after commit. Corrections are new files.
4. **Frozen actuals.** Elexon actuals are frozen at D+5; the settlement version used is recorded.
5. **Same scope as benchmark.** Target matches Elexon WINDFOR scope.
6. **No future information.** Only data known at D 10:00 (Europe/Istanbul) enters the model. Plant list is filtered by commissioning date.
7. **Clean evaluation.** Time-based split, walk-forward validation, last 3 months locked until tuning is final.
8. **Too-good alarm.** If error improves on WINDFOR by more than 20 %, or R² is suspiciously high, results are not published until a leakage review is done.

## Layout

```
forecasts/YYYY/MM/YYYY-MM-DD.csv   # D+1 forecast, committed on day D
actuals/YYYY/MM/YYYY-MM-DD.csv     # frozen Elexon actuals, committed on D+5
```

Units: generation in MW, half-hourly settlement periods, timestamps in UTC.

## Data sources and attribution

- Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Underlying model data from national weather services (ECMWF, UK Met Office, DWD, Météo-France, KNMI, DMI, NOAA).
- Generation data: Elexon BMRS (Insights Solution).

Non-commercial project by Baseload AI.
