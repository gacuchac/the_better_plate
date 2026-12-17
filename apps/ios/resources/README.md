App icon and splash are drawn from the logo (`apps/web/public/icon.svg`) at full-bleed size, with no
transparency and no rounded corners (iOS rounds the icon itself). To redraw them:

    convert -size 1024x1024 xc:'#FAFBF9' -fill none -stroke '#17211E' -strokewidth 48 -draw "circle 512,512 512,208" -stroke '#719B87' -draw "circle 512,512 512,320" -alpha off PNG24:ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png
    convert -size 2732x2732 xc:'#FAFBF9' -fill none -stroke '#17211E' -strokewidth 30 -draw "circle 1366,1366 1366,1176" -stroke '#719B87' -draw "circle 1366,1366 1366,1246" -alpha off PNG24:splash.png   # copy to the three Splash.imageset files
