#!/usr/bin/env python3
"""
Quick test script to verify theta WebSocket is working.

Usage:
    python test_theta_ws.py

This will connect to the WebSocket and print any theta updates received.
"""

import asyncio
import websockets
import json
from datetime import datetime


async def test_theta_websocket():
    uri = "ws://localhost:8000/api/v1/ws/market"
    
    print(f"Connecting to {uri}...")
    
    try:
        async with websockets.connect(uri) as websocket:
            print("✓ Connected!")
            print("Waiting for theta updates...\n")
            
            timeout_count = 0
            
            while timeout_count < 3:
                try:
                    message = await asyncio.wait_for(websocket.recv(), timeout=15.0)
                    data = json.loads(message)
                    
                    if data.get("type") == "theta_update":
                        timestamp = datetime.fromisoformat(data["timestamp"]).strftime("%H:%M:%S")
                        print(f"[{timestamp}] {data['symbol']}:")
                        print(f"  Spot Price: {data['underlying_price']:.2f}")
                        print(f"  CE Theta:   {data['ce_theta']:.2f}")
                        print(f"  PE Theta:   {data['pe_theta']:.2f}")
                        print(f"  Delta:      {data['ce_theta'] - data['pe_theta']:.2f}")
                        print()
                        timeout_count = 0  # Reset timeout counter
                    else:
                        print(f"Received other message type: {data.get('type')}")
                        
                except asyncio.TimeoutError:
                    timeout_count += 1
                    print(f"No message received for 15 seconds (attempt {timeout_count}/3)")
                    if timeout_count >= 3:
                        print("\n⚠ No theta updates received after 45 seconds")
                        print("Check if:")
                        print("  1. Backend is running")
                        print("  2. Theta tracker is started")
                        print("  3. Logs in backend/logs/app.log")
                        break
                        
    except websockets.exceptions.WebSocketException as e:
        print(f"\n✗ WebSocket error: {e}")
        print("\nMake sure the backend is running:")
        print("  cd backend")
        print("  python -m uvicorn app.main:app --reload")
    except KeyboardInterrupt:
        print("\n\nStopped by user")
    except Exception as e:
        print(f"\n✗ Error: {e}")


if __name__ == "__main__":
    print("=" * 60)
    print("Theta WebSocket Test")
    print("=" * 60)
    print()
    
    asyncio.run(test_theta_websocket())
