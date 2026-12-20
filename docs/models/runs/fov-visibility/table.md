
**scale_rule, synth_test_scale_ok** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 491 | 38 | 0.08 | 0.50 | 0.14 | 0.08 (0.08, 1.00) | 0.00 | 0.05 |
| hemisphere | 510 | 51 | 0.10 | 0.50 | 0.18 | 0.10 (0.10, 1.00) | 0.00 | 0.05 |
| brainstem | 804 | 71 | 0.09 | 0.50 | 0.16 | 0.09 (0.09, 1.00) | 0.00 | 0.05 |
| cerebellum | 764 | 103 | 0.13 | 0.50 | 0.24 | 0.13 (0.13, 1.00) | 0.00 | 0.05 |
| cortex | 2072 | 531 | 0.26 | 0.50 | 0.41 | 0.26 (0.26, 1.00) | 0.00 | 0.05 |
| white_matter | 2072 | 1067 | 0.51 | 0.50 | 0.68 | 0.51 (0.51, 1.00) | 0.00 | 0.05 |
| striatum | 614 | 132 | 0.21 | 0.50 | 0.35 | 0.21 (0.21, 1.00) | 0.00 | 0.05 |
| laminae | 1087 | 260 | 0.24 | 0.50 | 0.39 | 0.24 (0.24, 1.00) | 0.00 | 0.05 |
| cells | 1386 | 611 | 0.44 | 0.50 | 0.61 | 0.44 (0.44, 1.00) | 0.00 | 0.05 |
| vessels | 1861 | 972 | 0.52 | 0.50 | 0.69 | 0.52 (0.52, 1.00) | 0.00 | 0.05 |
| background | 4400 | 1170 | 0.27 | 0.50 | 0.42 | 0.27 (0.27, 1.00) | 0.00 | 0.05 |

**scale_rule, synth_test** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 4400 | 38 | 0.01 | 0.95 | 0.14 | 0.08 (0.01, 8.96) | 0.26 | 0.05 |
| hemisphere | 4400 | 51 | 0.01 | 0.95 | 0.18 | 0.10 (0.01, 8.63) | 0.30 | 0.05 |
| brainstem | 4400 | 71 | 0.02 | 0.92 | 0.16 | 0.09 (0.02, 5.47) | 0.27 | 0.05 |
| cerebellum | 4400 | 103 | 0.02 | 0.92 | 0.24 | 0.13 (0.02, 5.76) | 0.34 | 0.05 |
| cortex | 4400 | 531 | 0.12 | 0.80 | 0.41 | 0.26 (0.12, 2.12) | 0.39 | 0.05 |
| white_matter | 4400 | 1067 | 0.24 | 0.85 | 0.68 | 0.51 (0.24, 2.12) | 0.60 | 0.05 |
| striatum | 4400 | 132 | 0.03 | 0.94 | 0.35 | 0.21 (0.03, 7.17) | 0.44 | 0.05 |
| laminae | 4400 | 260 | 0.06 | 0.90 | 0.39 | 0.24 (0.06, 4.05) | 0.44 | 0.05 |
| cells | 4400 | 611 | 0.14 | 0.90 | 0.61 | 0.44 (0.14, 3.17) | 0.59 | 0.05 |
| vessels | 4400 | 972 | 0.22 | 0.87 | 0.69 | 0.52 (0.22, 2.36) | 0.62 | 0.05 |
| background | 4400 | 1170 | 0.27 | 0.50 | 0.42 | 0.27 (0.27, 1.00) | 0.00 | 0.05 |

**scale_rule, cv_synthetic** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 9200 | 106 | 0.01 | 0.95 | 0.20 | 0.11 (0.01, 9.66) | 0.32 | per fold (nested, synthetic items) |
| hemisphere | 9200 | 100 | 0.01 | 0.95 | 0.18 | 0.10 (0.01, 8.98) | 0.30 | per fold (nested, synthetic items) |
| brainstem | 9200 | 137 | 0.01 | 0.92 | 0.16 | 0.08 (0.01, 5.69) | 0.27 | per fold (nested, synthetic items) |
| cerebellum | 9200 | 185 | 0.02 | 0.92 | 0.21 | 0.12 (0.02, 5.97) | 0.32 | per fold (nested, synthetic items) |
| cortex | 9200 | 1010 | 0.11 | 0.81 | 0.40 | 0.25 (0.11, 2.26) | 0.39 | per fold (nested, synthetic items) |
| white_matter | 9200 | 2056 | 0.22 | 0.86 | 0.67 | 0.51 (0.22, 2.26) | 0.60 | per fold (nested, synthetic items) |
| striatum | 9200 | 251 | 0.03 | 0.95 | 0.36 | 0.22 (0.03, 7.91) | 0.44 | per fold (nested, synthetic items) |
| laminae | 9200 | 463 | 0.05 | 0.90 | 0.36 | 0.22 (0.05, 4.33) | 0.42 | per fold (nested, synthetic items) |
| cells | 9200 | 1575 | 0.17 | 0.89 | 0.66 | 0.49 (0.17, 2.84) | 0.62 | per fold (nested, synthetic items) |
| vessels | 9200 | 2076 | 0.23 | 0.85 | 0.67 | 0.50 (0.23, 2.22) | 0.60 | per fold (nested, synthetic items) |
| background | 9200 | 2412 | 0.26 | 0.50 | 0.42 | 0.26 (0.26, 1.00) | 0.00 | per fold (nested, synthetic items) |

**scale_rule, cv_bank** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 2940 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| hemisphere | 2940 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| brainstem | 2660 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| cerebellum | 2296 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| cortex | 1633 | 499 | 0.31 | 1.00 | 1.00 | 1.00 (0.31, 3.27) | 1.00 | per fold (nested, bank items) |
| white_matter | 1510 | 376 | 0.25 | 1.00 | 1.00 | 1.00 (0.25, 4.02) | 1.00 | per fold (nested, bank items) |
| striatum | 2618 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| laminae | 1920 | 142 | 0.07 | 1.00 | 1.00 | 1.00 (0.07, 13.52) | 1.00 | per fold (nested, bank items) |
| cells | 2508 | 540 | 0.22 | 0.96 | 0.87 | 0.77 (0.22, 3.57) | 0.84 | per fold (nested, bank items) |
| vessels | 2002 | 608 | 0.30 | 0.95 | 0.90 | 0.82 (0.30, 2.70) | 0.86 | per fold (nested, bank items) |
| background | 2682 | 162 | 0.06 | 0.50 | 0.11 | 0.06 (0.06, 1.00) | 0.00 | per fold (nested, bank items) |

**scale_rule, heldout_subject_weak** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 77 | 35 | 0.45 | 1.00 | 1.00 | 1.00 (0.45, 2.20) | 1.00 | 0.05 |
| white_matter | 62 | 20 | 0.32 | withheld | 1.00 | 1.00 (0.32, 3.10) | withheld | 0.05 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 99 | 15 | 0.15 | withheld | 1.00 | 1.00 (0.15, 6.60) | withheld | 0.05 |
| cells | 135 | 24 | 0.18 | withheld | 0.89 | 0.80 (0.18, 4.50) | withheld | 0.05 |
| vessels | 105 | 36 | 0.34 | 0.96 | 0.92 | 0.86 (0.34, 2.50) | 0.88 | 0.05 |
| background | 132 | 6 | 0.05 | withheld | 0.09 | 0.05 (0.05, 1.00) | withheld | 0.05 |

**scale_rule, heldout_slab_weak** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 77 | 35 | 0.45 | 1.00 | 1.00 | 1.00 (0.45, 2.20) | 1.00 | 0.05 |
| white_matter | 57 | 15 | 0.26 | withheld | 1.00 | 1.00 (0.26, 3.80) | withheld | 0.05 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 96 | 12 | 0.12 | withheld | 1.00 | 1.00 (0.12, 8.00) | withheld | 0.05 |
| cells | 135 | 24 | 0.18 | withheld | 0.89 | 0.80 (0.18, 4.50) | withheld | 0.05 |
| vessels | 101 | 32 | 0.32 | 0.96 | 0.91 | 0.84 (0.32, 2.66) | 0.88 | 0.05 |
| background | 132 | 6 | 0.05 | withheld | 0.09 | 0.05 (0.05, 1.00) | withheld | 0.05 |

**scale_rule, heldout_subject_heads** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 147 | 3 | 0.02 | withheld | 0.06 | 0.03 (0.02, 1.40) | withheld | 0.05 |
| white_matter | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.05 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 84 | 0 | 0.00 | withheld | - | - | withheld | 0.05 |
| cells | 133 | 13 | 0.10 | withheld | 0.63 | 0.46 (0.10, 4.75) | withheld | 0.05 |
| vessels | 63 | 0 | 0.00 | withheld | - | - | withheld | 0.05 |
| background | 147 | 42 | 0.29 | 0.50 | 0.44 | 0.29 (0.29, 1.00) | 0.00 | 0.05 |

**scale_rule, heldout_slab_heads** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 147 | 2 | 0.01 | withheld | 0.04 | 0.02 (0.01, 1.40) | withheld | 0.05 |
| white_matter | 147 | 4 | 0.03 | withheld | 0.07 | 0.04 (0.03, 1.40) | withheld | 0.05 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 84 | 0 | 0.00 | withheld | - | - | withheld | 0.05 |
| cells | 133 | 19 | 0.14 | withheld | 0.81 | 0.68 (0.14, 4.75) | withheld | 0.05 |
| vessels | 63 | 0 | 0.00 | withheld | - | - | withheld | 0.05 |
| background | 147 | 39 | 0.27 | 0.50 | 0.42 | 0.27 (0.27, 1.00) | 0.00 | 0.05 |

**scale_rule, heldout_subject_weak_scale_ok** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| hemisphere | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| brainstem | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| cerebellum | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| cortex | 35 | 35 | 1.00 | withheld | 1.00 | 1.00 (1.00, 1.00) | withheld | 0.05 |
| white_matter | 20 | 20 | 1.00 | withheld | 1.00 | 1.00 (1.00, 1.00) | withheld | 0.05 |
| striatum | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| laminae | 15 | 15 | 1.00 | withheld | 1.00 | 1.00 (1.00, 1.00) | withheld | 0.05 |
| cells | 30 | 24 | 0.80 | withheld | 0.89 | 0.80 (0.80, 1.00) | withheld | 0.05 |
| vessels | 42 | 36 | 0.86 | withheld | 0.92 | 0.86 (0.86, 1.00) | withheld | 0.05 |
| background | 132 | 6 | 0.05 | withheld | 0.09 | 0.05 (0.05, 1.00) | withheld | 0.05 |

**probe_linear, synth_test_scale_ok** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 491 | 38 | 0.08 | 0.90 | 0.83 | 0.91 (0.08, 11.70) | 0.81 | 0.80 |
| hemisphere | 510 | 51 | 0.10 | 0.82 | 0.67 | 0.80 (0.10, 7.99) | 0.64 | 0.75 |
| brainstem | 804 | 71 | 0.09 | 0.76 | 0.67 | 0.84 (0.09, 9.56) | 0.67 | 0.80 |
| cerebellum | 764 | 103 | 0.13 | 0.82 | 0.75 | 0.93 (0.13, 6.86) | 0.73 | 0.85 |
| cortex | 2072 | 531 | 0.26 | 0.80 | 0.74 | 0.89 (0.26, 3.49) | 0.69 | 0.80 |
| white_matter | 2072 | 1067 | 0.51 | 0.84 | 0.84 | 0.91 (0.51, 1.77) | 0.68 | 0.60 |
| striatum | 614 | 132 | 0.21 | 0.91 | 0.82 | 0.89 (0.21, 4.12) | 0.77 | 0.70 |
| laminae | 1087 | 260 | 0.24 | 0.79 | 0.73 | 0.92 (0.24, 3.84) | 0.70 | 0.85 |
| cells | 1386 | 611 | 0.44 | 0.80 | 0.78 | 0.86 (0.44, 1.95) | 0.59 | 0.70 |
| vessels | 1861 | 972 | 0.52 | 0.85 | 0.86 | 0.93 (0.52, 1.79) | 0.70 | 0.50 |
| background | 4400 | 1170 | 0.27 | 0.99 | 0.99 | 1.00 (0.27, 3.76) | 0.99 | 0.70 |

**probe_linear, synth_test** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 4400 | 38 | 0.01 | 0.91 | 0.83 | 0.90 (0.01, 104.12) | 0.83 | 0.80 |
| hemisphere | 4400 | 51 | 0.01 | 0.84 | 0.59 | 0.70 (0.01, 60.53) | 0.59 | 0.75 |
| brainstem | 4400 | 71 | 0.02 | 0.77 | 0.61 | 0.71 (0.02, 43.75) | 0.61 | 0.80 |
| cerebellum | 4400 | 103 | 0.02 | 0.82 | 0.65 | 0.68 (0.02, 28.87) | 0.65 | 0.85 |
| cortex | 4400 | 531 | 0.12 | 0.80 | 0.69 | 0.79 (0.12, 6.54) | 0.66 | 0.80 |
| white_matter | 4400 | 1067 | 0.24 | 0.86 | 0.76 | 0.82 (0.24, 3.39) | 0.68 | 0.60 |
| striatum | 4400 | 132 | 0.03 | 0.94 | 0.75 | 0.84 (0.03, 27.98) | 0.75 | 0.70 |
| laminae | 4400 | 260 | 0.06 | 0.79 | 0.62 | 0.63 (0.06, 10.63) | 0.60 | 0.85 |
| cells | 4400 | 611 | 0.14 | 0.90 | 0.77 | 0.85 (0.14, 6.12) | 0.74 | 0.70 |
| vessels | 4400 | 972 | 0.22 | 0.90 | 0.79 | 0.83 (0.22, 3.78) | 0.73 | 0.50 |
| background | 4400 | 1170 | 0.27 | 0.99 | 0.99 | 1.00 (0.27, 3.76) | 0.99 | 0.70 |

**probe_linear, cv_synthetic** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 9200 | 106 | 0.01 | 0.91 | 0.84 | 0.89 (0.01, 77.02) | 0.84 | per fold (nested, synthetic items) |
| hemisphere | 9200 | 100 | 0.01 | 0.92 | 0.72 | 0.74 (0.01, 68.01) | 0.73 | per fold (nested, synthetic items) |
| brainstem | 9200 | 137 | 0.01 | 0.79 | 0.70 | 0.74 (0.01, 49.51) | 0.71 | per fold (nested, synthetic items) |
| cerebellum | 9200 | 185 | 0.02 | 0.82 | 0.64 | 0.72 (0.02, 35.77) | 0.63 | per fold (nested, synthetic items) |
| cortex | 9200 | 1010 | 0.11 | 0.85 | 0.70 | 0.79 (0.11, 7.15) | 0.67 | per fold (nested, synthetic items) |
| white_matter | 9200 | 2056 | 0.22 | 0.86 | 0.75 | 0.80 (0.22, 3.59) | 0.67 | per fold (nested, synthetic items) |
| striatum | 9200 | 251 | 0.03 | 0.92 | 0.75 | 0.86 (0.03, 31.39) | 0.75 | per fold (nested, synthetic items) |
| laminae | 9200 | 463 | 0.05 | 0.80 | 0.57 | 0.58 (0.05, 11.61) | 0.55 | per fold (nested, synthetic items) |
| cells | 9200 | 1575 | 0.17 | 0.92 | 0.81 | 0.88 (0.17, 5.17) | 0.77 | per fold (nested, synthetic items) |
| vessels | 9200 | 2076 | 0.23 | 0.88 | 0.77 | 0.81 (0.23, 3.60) | 0.70 | per fold (nested, synthetic items) |
| background | 9200 | 2412 | 0.26 | 0.99 | 0.99 | 1.00 (0.26, 3.80) | 0.98 | per fold (nested, synthetic items) |

**probe_linear, cv_bank** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 2940 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| hemisphere | 2940 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| brainstem | 2660 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| cerebellum | 2296 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| cortex | 1633 | 499 | 0.31 | 0.81 | 0.73 | 0.81 (0.31, 2.67) | 0.61 | per fold (nested, bank items) |
| white_matter | 1510 | 376 | 0.25 | 0.82 | 0.72 | 0.79 (0.25, 3.19) | 0.62 | per fold (nested, bank items) |
| striatum | 2618 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| laminae | 1920 | 142 | 0.07 | 0.68 | 0.32 | 0.33 (0.07, 4.47) | 0.27 | per fold (nested, bank items) |
| cells | 2508 | 540 | 0.22 | 0.84 | 0.72 | 0.79 (0.22, 3.68) | 0.64 | per fold (nested, bank items) |
| vessels | 2002 | 608 | 0.30 | 0.77 | 0.67 | 0.58 (0.30, 1.92) | 0.51 | per fold (nested, bank items) |
| background | 2682 | 162 | 0.06 | 0.82 | 0.65 | 0.66 (0.06, 10.97) | 0.62 | per fold (nested, bank items) |

**probe_linear, heldout_subject_weak** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 77 | 35 | 0.45 | 0.90 | 0.90 | 0.98 (0.45, 2.15) | 0.82 | 0.75 |
| white_matter | 62 | 20 | 0.32 | withheld | 0.76 | 0.95 (0.32, 2.96) | withheld | 0.85 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 99 | 15 | 0.15 | withheld | 0.60 | 0.76 (0.15, 5.02) | withheld | 0.55 |
| cells | 135 | 24 | 0.18 | withheld | 0.77 | 0.76 (0.18, 4.29) | withheld | 0.75 |
| vessels | 105 | 36 | 0.34 | 0.83 | 0.79 | 0.89 (0.34, 2.61) | 0.70 | 0.50 |
| background | 132 | 6 | 0.05 | withheld | 0.59 | 0.63 (0.05, 13.81) | withheld | 0.80 |

**probe_linear, heldout_slab_weak** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 77 | 35 | 0.45 | 0.90 | 0.89 | 0.95 (0.45, 2.09) | 0.79 | 0.75 |
| white_matter | 57 | 15 | 0.26 | withheld | 0.83 | 0.97 (0.26, 3.70) | withheld | 0.85 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 96 | 12 | 0.12 | withheld | 0.47 | 0.64 (0.12, 5.12) | withheld | 0.55 |
| cells | 135 | 24 | 0.18 | withheld | 0.77 | 0.90 (0.18, 5.05) | withheld | 0.75 |
| vessels | 101 | 32 | 0.32 | 0.86 | 0.80 | 0.91 (0.32, 2.88) | 0.71 | 0.50 |
| background | 132 | 6 | 0.05 | withheld | 0.71 | 0.78 (0.05, 17.16) | withheld | 0.80 |

**probe_linear, heldout_subject_heads** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 147 | 3 | 0.02 | withheld | 0.08 | 0.04 (0.02, 1.72) | withheld | 0.75 |
| white_matter | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.85 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 84 | 0 | 0.00 | withheld | - | - | withheld | 0.55 |
| cells | 133 | 13 | 0.10 | withheld | 0.57 | 0.57 (0.10, 5.82) | withheld | 0.75 |
| vessels | 63 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| background | 147 | 42 | 0.29 | 0.64 | 0.45 | 0.73 (0.29, 2.55) | 0.41 | 0.80 |

**probe_linear, heldout_slab_heads** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 147 | 2 | 0.01 | withheld | 0.03 | 0.02 (0.01, 1.49) | withheld | 0.75 |
| white_matter | 147 | 4 | 0.03 | withheld | 0.08 | 0.04 (0.03, 1.59) | withheld | 0.85 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 84 | 0 | 0.00 | withheld | - | - | withheld | 0.55 |
| cells | 133 | 19 | 0.14 | withheld | 0.67 | 0.78 (0.14, 5.45) | withheld | 0.75 |
| vessels | 63 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| background | 147 | 39 | 0.27 | 0.67 | 0.52 | 0.83 (0.27, 3.13) | 0.51 | 0.80 |

**probe_linear, heldout_subject_weak_scale_ok** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| hemisphere | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| brainstem | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| cerebellum | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| cortex | 35 | 35 | 1.00 | withheld | 0.92 | 1.00 (1.00, 1.00) | withheld | 0.75 |
| white_matter | 20 | 20 | 1.00 | withheld | 0.79 | 1.00 (1.00, 1.00) | withheld | 0.85 |
| striatum | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| laminae | 15 | 15 | 1.00 | withheld | 0.93 | 1.00 (1.00, 1.00) | withheld | 0.55 |
| cells | 30 | 24 | 0.80 | withheld | 0.84 | 0.97 (0.80, 1.21) | withheld | 0.75 |
| vessels | 42 | 36 | 0.86 | withheld | 0.84 | 0.98 (0.86, 1.14) | withheld | 0.50 |
| background | 132 | 6 | 0.05 | withheld | 0.59 | 0.63 (0.05, 13.81) | withheld | 0.80 |

**probe_mlp, synth_test_scale_ok** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 491 | 38 | 0.08 | 0.92 | 0.82 | 0.93 (0.08, 12.03) | 0.81 | 0.80 |
| hemisphere | 510 | 51 | 0.10 | 0.89 | 0.83 | 0.91 (0.10, 9.07) | 0.81 | 0.70 |
| brainstem | 804 | 71 | 0.09 | 0.88 | 0.80 | 0.92 (0.09, 10.41) | 0.78 | 0.75 |
| cerebellum | 764 | 103 | 0.13 | 0.90 | 0.88 | 0.96 (0.13, 7.13) | 0.87 | 0.70 |
| cortex | 2072 | 531 | 0.26 | 0.91 | 0.88 | 0.95 (0.26, 3.72) | 0.84 | 0.70 |
| white_matter | 2072 | 1067 | 0.51 | 0.90 | 0.91 | 0.95 (0.51, 1.85) | 0.80 | 0.45 |
| striatum | 614 | 132 | 0.21 | 0.92 | 0.87 | 0.94 (0.21, 4.37) | 0.83 | 0.55 |
| laminae | 1087 | 260 | 0.24 | 0.92 | 0.89 | 0.96 (0.24, 4.00) | 0.85 | 0.55 |
| cells | 1386 | 611 | 0.44 | 0.82 | 0.81 | 0.90 (0.44, 2.04) | 0.65 | 0.35 |
| vessels | 1861 | 972 | 0.52 | 0.89 | 0.90 | 0.97 (0.52, 1.86) | 0.79 | 0.75 |
| background | 4400 | 1170 | 0.27 | 1.00 | 1.00 | 1.00 (0.27, 3.76) | 0.99 | 0.70 |

**probe_mlp, synth_test** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 4400 | 38 | 0.01 | 0.93 | 0.82 | 0.93 (0.01, 107.54) | 0.82 | 0.80 |
| hemisphere | 4400 | 51 | 0.01 | 0.90 | 0.77 | 0.86 (0.01, 74.36) | 0.77 | 0.70 |
| brainstem | 4400 | 71 | 0.02 | 0.89 | 0.75 | 0.87 (0.02, 54.15) | 0.75 | 0.75 |
| cerebellum | 4400 | 103 | 0.02 | 0.90 | 0.75 | 0.82 (0.02, 35.18) | 0.74 | 0.70 |
| cortex | 4400 | 531 | 0.12 | 0.91 | 0.85 | 0.93 (0.12, 7.71) | 0.83 | 0.70 |
| white_matter | 4400 | 1067 | 0.24 | 0.94 | 0.88 | 0.94 (0.24, 3.87) | 0.85 | 0.45 |
| striatum | 4400 | 132 | 0.03 | 0.94 | 0.84 | 0.92 (0.03, 30.57) | 0.84 | 0.55 |
| laminae | 4400 | 260 | 0.06 | 0.93 | 0.82 | 0.88 (0.06, 14.93) | 0.81 | 0.55 |
| cells | 4400 | 611 | 0.14 | 0.94 | 0.80 | 0.89 (0.14, 6.44) | 0.77 | 0.35 |
| vessels | 4400 | 972 | 0.22 | 0.92 | 0.87 | 0.95 (0.22, 4.31) | 0.83 | 0.75 |
| background | 4400 | 1170 | 0.27 | 1.00 | 1.00 | 1.00 (0.27, 3.76) | 0.99 | 0.70 |

**probe_mlp, cv_synthetic** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 9200 | 106 | 0.01 | 0.92 | 0.87 | 0.93 (0.01, 80.40) | 0.87 | per fold (nested, synthetic items) |
| hemisphere | 9200 | 100 | 0.01 | 0.93 | 0.76 | 0.86 (0.01, 78.71) | 0.76 | per fold (nested, synthetic items) |
| brainstem | 9200 | 137 | 0.01 | 0.87 | 0.80 | 0.86 (0.01, 57.48) | 0.80 | per fold (nested, synthetic items) |
| cerebellum | 9200 | 185 | 0.02 | 0.89 | 0.75 | 0.83 (0.02, 41.24) | 0.74 | per fold (nested, synthetic items) |
| cortex | 9200 | 1010 | 0.11 | 0.91 | 0.84 | 0.91 (0.11, 8.33) | 0.82 | per fold (nested, synthetic items) |
| white_matter | 9200 | 2056 | 0.22 | 0.93 | 0.86 | 0.92 (0.22, 4.11) | 0.82 | per fold (nested, synthetic items) |
| striatum | 9200 | 251 | 0.03 | 0.95 | 0.86 | 0.90 (0.03, 32.87) | 0.85 | per fold (nested, synthetic items) |
| laminae | 9200 | 463 | 0.05 | 0.87 | 0.75 | 0.82 (0.05, 16.33) | 0.74 | per fold (nested, synthetic items) |
| cells | 9200 | 1575 | 0.17 | 0.93 | 0.82 | 0.90 (0.17, 5.25) | 0.79 | per fold (nested, synthetic items) |
| vessels | 9200 | 2076 | 0.23 | 0.89 | 0.82 | 0.93 (0.23, 4.11) | 0.77 | per fold (nested, synthetic items) |
| background | 9200 | 2412 | 0.26 | 1.00 | 1.00 | 1.00 (0.26, 3.81) | 0.99 | per fold (nested, synthetic items) |

**probe_mlp, cv_bank** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 2940 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| hemisphere | 2940 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| brainstem | 2660 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| cerebellum | 2296 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| cortex | 1633 | 499 | 0.31 | 0.90 | 0.87 | 0.94 (0.31, 3.06) | 0.81 | per fold (nested, bank items) |
| white_matter | 1510 | 376 | 0.25 | 0.89 | 0.86 | 0.91 (0.25, 3.67) | 0.82 | per fold (nested, bank items) |
| striatum | 2618 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| laminae | 1920 | 142 | 0.07 | 0.77 | 0.61 | 0.62 (0.07, 8.37) | 0.58 | per fold (nested, bank items) |
| cells | 2508 | 540 | 0.22 | 0.89 | 0.79 | 0.86 (0.22, 4.00) | 0.73 | per fold (nested, bank items) |
| vessels | 2002 | 608 | 0.30 | 0.85 | 0.77 | 0.85 (0.30, 2.80) | 0.67 | per fold (nested, bank items) |
| background | 2682 | 162 | 0.06 | 0.86 | 0.71 | 0.78 (0.06, 12.89) | 0.69 | per fold (nested, bank items) |

**probe_mlp, heldout_subject_weak** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 77 | 35 | 0.45 | 1.00 | 1.00 | 1.00 (0.45, 2.20) | 1.00 | 0.85 |
| white_matter | 62 | 20 | 0.32 | withheld | 0.92 | 0.99 (0.32, 3.07) | withheld | 0.60 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 99 | 15 | 0.15 | withheld | 0.80 | 0.92 (0.15, 6.04) | withheld | 0.70 |
| cells | 135 | 24 | 0.18 | withheld | 0.87 | 0.95 (0.18, 5.34) | withheld | 0.65 |
| vessels | 105 | 36 | 0.34 | 0.87 | 0.83 | 0.93 (0.34, 2.71) | 0.75 | 0.35 |
| background | 132 | 6 | 0.05 | withheld | 0.55 | 0.55 (0.05, 12.16) | withheld | 0.45 |

**probe_mlp, heldout_slab_weak** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 77 | 35 | 0.45 | 0.99 | 0.99 | 1.00 (0.45, 2.20) | 0.97 | 0.85 |
| white_matter | 57 | 15 | 0.26 | withheld | 0.94 | 0.99 (0.26, 3.77) | withheld | 0.60 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 96 | 12 | 0.12 | withheld | 0.76 | 0.90 (0.12, 7.21) | withheld | 0.70 |
| cells | 135 | 24 | 0.18 | withheld | 0.96 | 0.98 (0.18, 5.53) | withheld | 0.65 |
| vessels | 101 | 32 | 0.32 | 0.95 | 0.94 | 0.98 (0.32, 3.08) | 0.91 | 0.35 |
| background | 132 | 6 | 0.05 | withheld | 0.67 | 0.77 (0.05, 16.86) | withheld | 0.45 |

**probe_mlp, heldout_subject_heads** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 147 | 3 | 0.02 | withheld | 0.08 | 0.03 (0.02, 1.56) | withheld | 0.85 |
| white_matter | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.60 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 84 | 0 | 0.00 | withheld | - | - | withheld | 0.70 |
| cells | 133 | 13 | 0.10 | withheld | 0.76 | 0.90 (0.10, 9.22) | withheld | 0.65 |
| vessels | 63 | 0 | 0.00 | withheld | - | - | withheld | 0.35 |
| background | 147 | 42 | 0.29 | 0.66 | 0.50 | 0.74 (0.29, 2.57) | 0.41 | 0.45 |

**probe_mlp, heldout_slab_heads** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 147 | 2 | 0.01 | withheld | 0.05 | 0.02 (0.01, 1.76) | withheld | 0.85 |
| white_matter | 147 | 4 | 0.03 | withheld | 0.08 | 0.06 (0.03, 2.06) | withheld | 0.60 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 84 | 0 | 0.00 | withheld | - | - | withheld | 0.70 |
| cells | 133 | 19 | 0.14 | withheld | 0.84 | 0.85 (0.14, 5.93) | withheld | 0.65 |
| vessels | 63 | 0 | 0.00 | withheld | - | - | withheld | 0.35 |
| background | 147 | 39 | 0.27 | 0.72 | 0.61 | 0.95 (0.27, 3.57) | 0.60 | 0.45 |

**probe_mlp, heldout_subject_weak_scale_ok** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| hemisphere | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| brainstem | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| cerebellum | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| cortex | 35 | 35 | 1.00 | withheld | 1.00 | 1.00 (1.00, 1.00) | withheld | 0.85 |
| white_matter | 20 | 20 | 1.00 | withheld | 0.92 | 1.00 (1.00, 1.00) | withheld | 0.60 |
| striatum | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| laminae | 15 | 15 | 1.00 | withheld | 0.89 | 1.00 (1.00, 1.00) | withheld | 0.70 |
| cells | 30 | 24 | 0.80 | withheld | 0.89 | 0.98 (0.80, 1.22) | withheld | 0.65 |
| vessels | 42 | 36 | 0.86 | withheld | 0.90 | 0.98 (0.86, 1.14) | withheld | 0.35 |
| background | 132 | 6 | 0.05 | withheld | 0.55 | 0.55 (0.05, 12.16) | withheld | 0.45 |

**cnn, synth_test_scale_ok** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 491 | 38 | 0.08 | 0.94 | 0.88 | 0.98 (0.08, 12.65) | 0.87 | 0.95 |
| hemisphere | 510 | 51 | 0.10 | 0.88 | 0.78 | 0.90 (0.10, 9.00) | 0.76 | 0.90 |
| brainstem | 804 | 71 | 0.09 | 0.97 | 0.91 | 0.98 (0.09, 11.11) | 0.90 | 0.90 |
| cerebellum | 764 | 103 | 0.13 | 0.87 | 0.83 | 0.94 (0.13, 6.97) | 0.82 | 0.95 |
| cortex | 2072 | 531 | 0.26 | 0.91 | 0.87 | 0.94 (0.26, 3.69) | 0.83 | 0.90 |
| white_matter | 2072 | 1067 | 0.51 | 0.87 | 0.87 | 0.94 (0.51, 1.83) | 0.74 | 0.75 |
| striatum | 614 | 132 | 0.21 | 0.93 | 0.83 | 0.87 (0.21, 4.05) | 0.78 | 0.90 |
| laminae | 1087 | 260 | 0.24 | 0.91 | 0.85 | 0.92 (0.24, 3.85) | 0.80 | 0.95 |
| cells | 1386 | 611 | 0.44 | 0.82 | 0.81 | 0.87 (0.44, 1.97) | 0.65 | 0.60 |
| vessels | 1861 | 972 | 0.52 | 0.89 | 0.89 | 0.97 (0.52, 1.86) | 0.78 | 0.80 |
| background | 4400 | 1170 | 0.27 | 0.99 | 0.97 | 0.99 (0.27, 3.73) | 0.96 | 0.90 |

**cnn, synth_test** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 4400 | 38 | 0.01 | 0.95 | 0.88 | 0.98 (0.01, 113.39) | 0.88 | 0.95 |
| hemisphere | 4400 | 51 | 0.01 | 0.89 | 0.77 | 0.89 (0.01, 76.39) | 0.77 | 0.90 |
| brainstem | 4400 | 71 | 0.02 | 0.98 | 0.89 | 0.97 (0.02, 60.08) | 0.89 | 0.90 |
| cerebellum | 4400 | 103 | 0.02 | 0.88 | 0.83 | 0.92 (0.02, 39.39) | 0.83 | 0.95 |
| cortex | 4400 | 531 | 0.12 | 0.92 | 0.87 | 0.94 (0.12, 7.80) | 0.85 | 0.90 |
| white_matter | 4400 | 1067 | 0.24 | 0.92 | 0.87 | 0.94 (0.24, 3.87) | 0.83 | 0.75 |
| striatum | 4400 | 132 | 0.03 | 0.97 | 0.83 | 0.87 (0.03, 28.95) | 0.83 | 0.90 |
| laminae | 4400 | 260 | 0.06 | 0.93 | 0.84 | 0.92 (0.06, 15.51) | 0.83 | 0.95 |
| cells | 4400 | 611 | 0.14 | 0.95 | 0.81 | 0.87 (0.14, 6.24) | 0.79 | 0.60 |
| vessels | 4400 | 972 | 0.22 | 0.92 | 0.88 | 0.96 (0.22, 4.36) | 0.85 | 0.80 |
| background | 4400 | 1170 | 0.27 | 0.99 | 0.97 | 0.99 (0.27, 3.73) | 0.96 | 0.90 |

**cnn, cv_synthetic** (kind: accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 9200 | 106 | 0.01 | 0.98 | 0.90 | 0.98 (0.01, 84.71) | 0.90 | per fold (nested, synthetic items) |
| hemisphere | 9200 | 100 | 0.01 | 0.92 | 0.77 | 0.83 (0.01, 76.33) | 0.77 | per fold (nested, synthetic items) |
| brainstem | 9200 | 137 | 0.01 | 0.90 | 0.81 | 0.93 (0.01, 62.69) | 0.81 | per fold (nested, synthetic items) |
| cerebellum | 9200 | 185 | 0.02 | 0.87 | 0.75 | 0.84 (0.02, 41.65) | 0.75 | per fold (nested, synthetic items) |
| cortex | 9200 | 1010 | 0.11 | 0.92 | 0.84 | 0.92 (0.11, 8.39) | 0.82 | per fold (nested, synthetic items) |
| white_matter | 9200 | 2056 | 0.22 | 0.92 | 0.84 | 0.92 (0.22, 4.13) | 0.79 | per fold (nested, synthetic items) |
| striatum | 9200 | 251 | 0.03 | 0.98 | 0.84 | 0.81 (0.03, 29.74) | 0.84 | per fold (nested, synthetic items) |
| laminae | 9200 | 463 | 0.05 | 0.94 | 0.77 | 0.84 (0.05, 16.67) | 0.77 | per fold (nested, synthetic items) |
| cells | 9200 | 1575 | 0.17 | 0.95 | 0.84 | 0.85 (0.17, 4.98) | 0.81 | per fold (nested, synthetic items) |
| vessels | 9200 | 2076 | 0.23 | 0.92 | 0.83 | 0.93 (0.23, 4.12) | 0.78 | per fold (nested, synthetic items) |
| background | 9200 | 2412 | 0.26 | 0.99 | 0.97 | 0.99 (0.26, 3.78) | 0.96 | per fold (nested, synthetic items) |

**cnn, cv_bank** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 2940 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| hemisphere | 2940 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| brainstem | 2660 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| cerebellum | 2296 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| cortex | 1633 | 499 | 0.31 | 0.99 | 0.99 | 1.00 (0.31, 3.27) | 0.99 | per fold (nested, bank items) |
| white_matter | 1510 | 376 | 0.25 | 1.00 | 0.99 | 1.00 (0.25, 4.02) | 0.99 | per fold (nested, bank items) |
| striatum | 2618 | 0 | 0.00 | withheld | - | - | withheld | per fold (nested, bank items) |
| laminae | 1920 | 142 | 0.07 | 0.99 | 0.98 | 0.99 (0.07, 13.41) | 0.98 | per fold (nested, bank items) |
| cells | 2508 | 540 | 0.22 | 0.94 | 0.91 | 0.95 (0.22, 4.42) | 0.88 | per fold (nested, bank items) |
| vessels | 2002 | 608 | 0.30 | 0.91 | 0.88 | 0.97 (0.30, 3.18) | 0.84 | per fold (nested, bank items) |
| background | 2682 | 162 | 0.06 | 0.85 | 0.67 | 0.73 (0.06, 12.08) | 0.65 | per fold (nested, bank items) |

**cnn, heldout_subject_weak** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 77 | 35 | 0.45 | 1.00 | 1.00 | 1.00 (0.45, 2.20) | 1.00 | 0.15 |
| white_matter | 62 | 20 | 0.32 | withheld | 1.00 | 1.00 (0.32, 3.10) | withheld | 0.45 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 99 | 15 | 0.15 | withheld | 1.00 | 1.00 (0.15, 6.60) | withheld | 0.40 |
| cells | 135 | 24 | 0.18 | withheld | 0.96 | 0.97 (0.18, 5.48) | withheld | 0.70 |
| vessels | 105 | 36 | 0.34 | 0.92 | 0.91 | 0.99 (0.34, 2.88) | 0.87 | 0.65 |
| background | 132 | 6 | 0.05 | withheld | 0.80 | 0.79 (0.05, 17.44) | withheld | 0.75 |

**cnn, heldout_slab_weak** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 77 | 35 | 0.45 | 1.00 | 1.00 | 1.00 (0.45, 2.20) | 1.00 | 0.15 |
| white_matter | 57 | 15 | 0.26 | withheld | 1.00 | 1.00 (0.26, 3.80) | withheld | 0.45 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 96 | 12 | 0.12 | withheld | 1.00 | 1.00 (0.12, 8.00) | withheld | 0.40 |
| cells | 135 | 24 | 0.18 | withheld | 0.98 | 1.00 (0.18, 5.61) | withheld | 0.70 |
| vessels | 101 | 32 | 0.32 | 0.95 | 0.94 | 0.98 (0.32, 3.10) | 0.91 | 0.65 |
| background | 132 | 6 | 0.05 | withheld | 0.60 | 0.74 (0.05, 16.33) | withheld | 0.75 |

**cnn, heldout_subject_heads** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 147 | 3 | 0.02 | withheld | 0.06 | 0.04 (0.02, 1.91) | withheld | 0.15 |
| white_matter | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.45 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 84 | 0 | 0.00 | withheld | - | - | withheld | 0.40 |
| cells | 133 | 13 | 0.10 | withheld | 0.70 | 0.83 (0.10, 8.54) | withheld | 0.70 |
| vessels | 63 | 0 | 0.00 | withheld | - | - | withheld | 0.65 |
| background | 147 | 42 | 0.29 | 0.55 | 0.17 | 0.68 (0.29, 2.37) | 0.26 | 0.75 |

**cnn, heldout_slab_heads** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| hemisphere | 147 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| brainstem | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cerebellum | 105 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| cortex | 147 | 2 | 0.01 | withheld | 0.04 | 0.02 (0.01, 1.58) | withheld | 0.15 |
| white_matter | 147 | 4 | 0.03 | withheld | 0.07 | 0.11 (0.03, 4.02) | withheld | 0.45 |
| striatum | 126 | 0 | 0.00 | withheld | - | - | withheld | 0.50 |
| laminae | 84 | 0 | 0.00 | withheld | - | - | withheld | 0.40 |
| cells | 133 | 19 | 0.14 | withheld | 0.88 | 0.95 (0.14, 6.68) | withheld | 0.70 |
| vessels | 63 | 0 | 0.00 | withheld | - | - | withheld | 0.65 |
| background | 147 | 39 | 0.27 | 0.55 | 0.19 | 0.62 (0.27, 2.33) | 0.28 | 0.75 |

**cnn, heldout_subject_weak_scale_ok** (kind: consistency_not_accuracy)

| label | n | pos | prevalence | BA | F1 | PR-AUC (floor, lift) | MCC | cutoff |
|---|---|---|---|---|---|---|---|---|
| whole_brain | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| hemisphere | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| brainstem | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| cerebellum | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| cortex | 35 | 35 | 1.00 | withheld | 1.00 | 1.00 (1.00, 1.00) | withheld | 0.15 |
| white_matter | 20 | 20 | 1.00 | withheld | 1.00 | 1.00 (1.00, 1.00) | withheld | 0.45 |
| striatum | 0 | 0 | - | withheld | - | - | withheld | 0.50 |
| laminae | 15 | 15 | 1.00 | withheld | 1.00 | 1.00 (1.00, 1.00) | withheld | 0.40 |
| cells | 30 | 24 | 0.80 | withheld | 0.96 | 0.97 (0.80, 1.22) | withheld | 0.70 |
| vessels | 42 | 36 | 0.86 | withheld | 0.91 | 0.99 (0.86, 1.15) | withheld | 0.65 |
| background | 132 | 6 | 0.05 | withheld | 0.80 | 0.79 (0.05, 17.44) | withheld | 0.75 |
