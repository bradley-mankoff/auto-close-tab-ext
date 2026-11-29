#!/bin/sh
# Local install of the Safari extension, signed with the free Apple ID cert.
# Team H5XH69YNZM, the free Apple ID personal team (Apple Development cert).
# Rebuilds dist/safari, builds the macOS container app, installs to
# ~/Applications. Run again after every src/ change, then re-enable in
# Safari Settings > Extensions if needed.
node build.mjs --browser=safari

xcodebuild -project "safari-ext/Aging tabs/Aging tabs.xcodeproj" \
  -scheme "Aging tabs (macOS)" -configuration Debug -destination "platform=macOS" build \
  CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM=H5XH69YNZM CODE_SIGN_IDENTITY="Apple Development" \
  2>/dev/null | grep -E "BUILD (SUCCEEDED|FAILED)|error:" || true

APP=$(ls -d ~/Library/Developer/Xcode/DerivedData/Aging_tabs-*/Build/Products/Debug/Aging\ tabs.app)
mkdir -p ~/Applications
rm -rf ~/Applications/Aging\ tabs.app
cp -R "$APP" ~/Applications/

echo "Installed to ~/Applications/Aging tabs.app — launching to register with Safari."
open ~/Applications/Aging\ tabs.app
