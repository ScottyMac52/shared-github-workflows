import pytest

from quality_fixture.calculator import magnitude


@pytest.mark.parametrize(("value", "expected"), [(2, 2), (-2, 2), (0, 0)])
def test_magnitude(value: int, expected: int) -> None:
    assert magnitude(value) == expected
