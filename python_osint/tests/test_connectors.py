import unittest
from python_osint.connectors import CONNECTOR_REGISTRY
from python_osint.connectors.website import extract_html_summary, parse_rss_xml


class TestOsintConnectors(unittest.TestCase):
    def test_tier2_connectors_registered(self):
        for name in ["telegram", "twitch", "vimeo", "dailymotion", "newsapi", "flickr", "unsplash", "mediacloud"]:
            self.assertIn(name, CONNECTOR_REGISTRY)

    def test_match_score(self):
        from python_osint.models import compute_match_score

        high = compute_match_score("rust osint", title="Rust OSINT Engine", body="Fast", engagement=100)
        low = compute_match_score("rust osint", title="Cooking Recipe", body="Pasta", engagement=0)
        self.assertGreater(high, low)

    def test_multi_signal_verification_and_clustering(self):
        from python_osint.verification import verify_candidate_signals, cluster_candidates

        seed = {
            "avatar_hash": "abc123",
            "bio": "Security researcher in Berlin",
            "links": ["https://github.com/alice"],
            "location": "Berlin",
        }
        cand_high = {
            "platform": "github",
            "username": "alice",
            "source_url": "https://github.com/alice",
            "avatar_hash": "abc123",
            "bio": "Researcher based in Berlin",
        }
        cand_low = {
            "platform": "reddit",
            "username": "alice",
            "source_url": "https://reddit.com/u/alice",
            "bio": "Cooking and gardening",
        }
        self.assertEqual(verify_candidate_signals(seed, cand_high)["confidence"], "high")
        self.assertEqual(verify_candidate_signals(seed, cand_low)["confidence"], "low")
        cluster = cluster_candidates("social_link", seed, [cand_high, cand_low])
        self.assertEqual(cluster["confidence"], "high")
        self.assertEqual(len(cluster["accounts"]), 2)

    def test_phash_and_cosine_similarity(self):
        from python_osint.reverse_image import compute_avatar_phash, phash_distance, cosine_similarity, run_reverse_image_search

        h1 = compute_avatar_phash(b"image-bytes-A")
        h2 = compute_avatar_phash(b"image-bytes-A")
        self.assertEqual(phash_distance(h1, h2), 0)
        self.assertAlmostEqual(cosine_similarity([1.0, 0.0], [1.0, 0.0]), 1.0)
        self.assertAlmostEqual(cosine_similarity([1.0, 0.0], [0.0, 1.0]), 0.0)
        self.assertEqual(run_reverse_image_search("/nonexistent.jpg"), [])

    def test_url_validation(self):
        conn = CONNECTOR_REGISTRY["website"]
        self.assertTrue(conn.validate_source("https://example.com/profile"))
        self.assertFalse(conn.validate_source("ftp://example.com/file"))
        self.assertFalse(conn.validate_source("not-a-url"))

    def test_connector_permissions(self):
        yt = CONNECTOR_REGISTRY["youtube"]
        self.assertEqual(yt.check_permissions("public_osint", "https://youtube.com/@test"), "unverified")
        self.assertEqual(yt.check_permissions("authorized_verification", "https://youtube.com/@test"), "permitted")

    def test_html_extraction(self):
        sample = "<html><head><title>Test Profile</title></head><body><p>Public bio text.</p></body></html>"
        out = extract_html_summary(sample)
        self.assertEqual(out["title"], "Test Profile")
        self.assertIn("Public bio text.", out["description"])

    def test_rss_parsing(self):
        xml = """<?xml version="1.0"?>
        <rss version="2.0"><channel><title>Feed</title>
        <item><title>Post 1</title><link>https://example.com/1</link><description>Hello</description></item>
        </channel></rss>"""
        items = parse_rss_xml(xml, "https://example.com/rss.xml")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "Post 1")
        self.assertEqual(items[0]["source_url"], "https://example.com/1")

    def test_tier1_connectors_registered(self):
        for name in [
            "pypi", "npm", "codeberg", "bitbucket", "hackernews",
            "bluesky", "internet_archive", "wikidata", "openalex", "searxng",
        ]:
            self.assertIn(name, CONNECTOR_REGISTRY)
            self.assertEqual(
                CONNECTOR_REGISTRY[name].check_permissions("public_osint", "https://example.com"),
                "permitted",
            )


if __name__ == "__main__":
    unittest.main()

