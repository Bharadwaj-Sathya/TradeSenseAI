#!/usr/bin/env python3
"""
Simple test to verify theta tracker generates and would broadcast data.
Run this to see what data would be sent.
"""

import asyncio
from datetime import datetime


async def mock_broadcast(message):
    """Mock broadcast function to see what would be sent."""
    print("\n" + "="*60)
    print(f"BROADCAST at {datetime.now().strftime('%H:%M:%S')}")
    print("="*60)
    print(f"Type: {message['type']}")
    print(f"Symbol: {message['symbol']}")
    print(f"Timestamp: {message['timestamp']}")
    print(f"CE Theta: {message['ce_theta']:.2f}")
    print(f"PE Theta: {message['pe_theta']:.2f}")
    print(f"Underlying Price: {message['underlying_price']:.2f}")
    print("="*60)


async def test_theta_generation():
    """Test theta data generation without full app context."""
    from app.features.market_data.theta_tracker import ThetaTracker
    
    # Create a mock breeze client (we'll use simulation mode anyway)
    class MockBreeze:
        pass
    
    tracker = ThetaTracker(
        breeze=MockBreeze(),
        broadcast_callback=mock_broadcast,
    )
    
    print("Testing theta tracker data generation...")
    print("Tracking NIFTY and SENSEX for 30 seconds...\n")
    
    # Manually call track methods
    for i in range(3):
        print(f"\n--- Iteration {i+1} ---")
        await tracker._track_symbol("NIFTY")
        await tracker._track_symbol("SENSEX")
        
        if i < 2:
            print("\nWaiting 10 seconds...")
            await asyncio.sleep(10)
    
    print("\n✓ Test complete!")
    print("\nIf you saw broadcast messages above, the theta tracker is working.")
    print("If not, there's an issue with the theta calculation or broadcast logic.")


if __name__ == "__main__":
    asyncio.run(test_theta_generation())
