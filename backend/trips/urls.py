from django.urls import path

from . import views

urlpatterns = [
    path("plan", views.plan),
    path("heatmap", views.heatmap_view),
    path("places", views.places),
    path("town", views.town),
]
