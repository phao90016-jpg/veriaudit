import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))
import common
from e3_detection import mmd2_unbiased, permutation_test, run


class Sampling(unittest.TestCase):
    def test_seed_and_statistic(self):
        x = ["aaa", "aab", "aab", "ccc"]
        y = ["xxx", "bbc", "abc", "ddd"]
        observed = permutation_test(x, y, n_perm=60, seed=7, group_size=2)
        self.assertAlmostEqual(observed[0], mmd2_unbiased(x, y))
        self.assertEqual(observed, permutation_test(x, y, n_perm=60, seed=7, group_size=2))
        self.assertEqual(permutation_test(["a"] * 4, ["a"] * 4)[1], 1)
        with self.assertRaises(ValueError):
            permutation_test(x, y, group_size=3)

    def test_synthetic_isolation(self):
        with TemporaryDirectory() as tmp, patch.object(common, "RESULTS", Path(tmp)):
            rows = run(n_per_prompt=2, n_perm=99, repeats=2)
            self.assertEqual(len(rows), 4)
            self.assertFalse((Path(tmp) / "e3_detection.csv").exists())
            self.assertTrue((Path(tmp) / "e3_synthetic.json").exists())
            with self.assertRaises(ValueError):
                run(model_path=tmp, swap_path=tmp)
