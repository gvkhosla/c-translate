import http.client
import json
import threading
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer

import board


class BoardTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), board.Board)
        self.server.provider = 'codex'
        self.host = f'127.0.0.1:{self.server.server_port}'
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def send(self, body, origin=None):
        conn = http.client.HTTPConnection(self.host, timeout=2)
        self.addCleanup(conn.close)
        conn.request('POST', '/sketch', json.dumps(body), {'Origin': origin or 'http://' + self.host})
        result = conn.getresponse()
        return result.status, json.load(result)

    @patch('board.sketch', return_value=None)
    def test_chatter_keeps_prior_card(self, mock):
        prior = {'read': 'Stop renewal', 'steps': ['Cancel', 'No renewal'], 'check': ''}
        self.assertEqual(self.send({'notes': 'Thanks.', 'prior': prior}), (200, {'card': None}))
        mock.assert_called_once_with('codex', 'Thanks.', prior)

    @patch('board.sketch')
    def test_foreign_origin_and_empty_notes_never_call_cli(self, mock):
        self.assertEqual(self.send({'notes': 'Hello'}, 'https://other.invalid')[0], 403)
        self.assertEqual(self.send({'notes': ' '})[0], 400)
        mock.assert_not_called()

    @patch('board.sketch', side_effect=ValueError('bad json'))
    def test_bad_output_returns_recoverable_error(self, mock):
        status, body = self.send({'notes': 'Cancel renewal.'})
        self.assertEqual(status, 502)
        self.assertIn('retry', body['error'])
