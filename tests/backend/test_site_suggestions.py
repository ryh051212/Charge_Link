"""建站建议的空间边界、来源去重及写入测试。"""
from math import degrees

import pytest
from pydantic import ValidationError

from backend.operations.site_suggestions import Suggestion, common_point, distance_m, snapshot


def place(metres, radius=0):
    return {"lng": 113.84, "lat": 34.02 + degrees(metres / 6371000), "radius": radius}


@pytest.mark.parametrize("r1,r2,gap,overlaps", [
    (0, 0, 59, True), (0, 0, 61, False),
    (0, 200, 199, True), (0, 200, 201, False),
    (200, 300, 450, True), (200, 300, 501, False),
    (900, 100, 70, True), (100, 100, 0, True),
])
def test_exact_overlap_location(r1, r2, gap, overlaps):
    a, b = place(0, r1), place(gap, r2)
    point = common_point(a, b)
    assert (point is not None) == overlaps
    if point:
        assert point == pytest.approx(common_point(b, a))
        if r1 or r2:
            reference = {"lng": point[0], "lat": point[1]}
            assert distance_m(reference, a) <= r1 + 0.001
            assert distance_m(reference, b) <= r2 + 0.001


def test_snapshot_counts_devices_and_does_not_disclose_identifiers():
    from datetime import datetime, timezone
    from backend.operations.site_suggestions import device_key

    class Cursor:
        def execute(self, sql):
            self.sql = sql

        def fetchall(self):
            if "mobile_site_references" in self.sql:
                return [(1, 2, 113.84, 34.02), (1, 3, 113.84, 34.02)]
            return [(i, device_key(user), "测试地点", 113.84, 34.02, 200, datetime.now(timezone.utc))
                    for i, user in [(1, "device-one"), (2, "device-two"), (3, "device-two")]]

    response = snapshot(Cursor(), "device-one")
    assert response["items"][0]["mine"]
    assert response["items"][0]["others"] == 1
    assert not response["items"][1]["mine"]
    assert "device-two" not in str(response)
    assert device_key("device-two") not in str(response)


def test_reject_large_or_invalid_geometry():
    for change in [{"radius": 1001}, {"lng": float("nan")}, {"lat": 100}]:
        with pytest.raises(ValidationError):
            Suggestion(device="device-one", name="测试", **{**place(0), **change})
